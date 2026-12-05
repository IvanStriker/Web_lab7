const { HttpError } = require('../common/http');
const { exportKeyPattern } = require('../common/telegram');
const { getConnection } = require('../indexing/connection');
const { embedQuery } = require('../indexing/embeddings');
const { createMessageStore, openMessagePool } = require('../indexing/message-store');
const { isDeleted, deletedFiles, index, chunks } = require('../indexing/vectors');

const allowedCounts = new Set([3, 5, 10]);
const candidateCount = 100;
const previewLength = 140;
const contextLimit = 4;
let messageStore;

function getMessageStore() {
    return messageStore ??= createMessageStore(openMessagePool());
}

function sourceOf(sources) {
    try {
        const [source] = JSON.parse(sources);
        return Number.isSafeInteger(source?.id) ? source : null;
    } catch {
        return null;
    }
}

function fieldsFrom(values) {
    if (!Array.isArray(values)) return values ?? {};
    const fields = Object.create(null);
    for (let i = 0; i < values.length; i += 2) fields[values[i]] = values[i + 1];
    return fields;
}

function searchHits(response) {
    if (typeof response[0] === 'number') {
        const hits = [];
        for (let i = 1; i < response.length; i += 2) {
            hits.push({ id: response[i], fields: fieldsFrom(response[i + 1]) });
        }
        return hits;
    }

    return (fieldsFrom(response).results ?? []).map(result => {
        const fields = fieldsFrom(result);
        return { id: fields.id, fields: fieldsFrom(fields.extra_attributes) };
    });
}

async function nearest(redis, embedding) {
    try {
        const response = await redis.call('FT.SEARCH', index, '*=>[KNN $k @embedding $vector AS distance]',
            'PARAMS', 4, 'k', candidateCount, 'vector', embedding, 'SORTBY', 'distance', 'ASC',
            'RETURN', 2, 'fileKey', 'sources', 'LIMIT', 0, candidateCount, 'DIALECT', 2);
        return searchHits(response);
    } catch (error) {
        if (/unknown index|no such index/i.test(error.message)) return [];
        throw error;
    }
}

async function search(input, signal, emit) {
    const query = typeof input?.query === 'string' ? input.query.trim() : '';
    if (!query || query.length > 1500) throw new HttpError(400, 'Введите запрос длиной до 1500 символов');
    const k = input.k;
    if (!allowedCounts.has(k)) throw new HttpError(400, 'Выберите 3, 5 или 10 результатов');

    emit?.({ type: 'status', message: 'Готовим запрос к поиску…' });
    const redis = getConnection();
    const embedding = await embedQuery(query, signal);
    signal.throwIfAborted();
    emit?.({ type: 'status', message: 'Ищем совпадения…' });
    const hits = await nearest(redis, embedding);
    const files = new Set();
    const matches = [];
    const seen = new Set();
    for (const { id, fields } of hits) {
        signal.throwIfAborted();
        const { fileKey, sources } = fields;
        const source = sourceOf(sources);
        if (!source || !exportKeyPattern.test(fileKey)) continue;
        const messageKey = fileKey + ':' + source.id;
        if (seen.has(messageKey)) continue;
        seen.add(messageKey);
        files.add(fileKey);
        matches.push({ id, fileKey, source });
    }
    if (!matches.length) return [];
    const deleted = await deletedFiles(redis, [...files]);
    const available = matches.filter(match => !deleted.has(match.fileKey));
    const onRow = emit && (row => emit({ type: 'match', match: formatThread(row, available) }));
    const rows = await getMessageStore().readThreads(available, k, contextLimit, signal, onRow);
    return rows?.map(row => formatThread(row, available)) ?? [];
}

function formatThread({ position, id: rootId, text, author, date, matched_replies, first_replies, following }, available) {
    const { id } = available[position];
    const preview = [...text].slice(0, previewLength).join('');
    const replies = [
        ...matched_replies.map(reply => ({ ...formatMessage(reply), matched: true })),
        ...first_replies.map(reply => ({ ...formatMessage(reply), matched: false })),
    ];
    return { id, source: { id: Number(rootId), author, date },
        text, preview, truncated: preview.length < text.length, replies,
        following: following.map(formatMessage) };
}

function formatMessage({ id, text, author, date }) {
    return { source: { id, author, date }, text };
}

async function readMessage(id, signal) {
    const match = typeof id === 'string' && id.startsWith(chunks) && /^(.+):(\d+)$/.exec(id.slice(chunks.length));
    if (!match || !exportKeyPattern.test(match[1])) throw new HttpError(400, 'Некорректный ID результата');

    const redis = getConnection();
    const [fileKey, sources] = await redis.hmget(id, 'fileKey', 'sources');
    const source = sourceOf(sources);
    if (!source || fileKey !== match[1] || await isDeleted(redis, fileKey)) {
        throw new HttpError(404, 'Сообщение больше недоступно');
    }

    const [row] = await getMessageStore().read([{ fileKey, source }], 1, signal);
    if (row) return { text: row.text };
    throw new HttpError(404, 'Сообщение больше недоступно');
}

async function readContext(resultId, messageId, direction, signal) {
    const match = resultId.startsWith(chunks) && /^(.+):(\d+)$/.exec(resultId.slice(chunks.length));
    if (!match || !exportKeyPattern.test(match[1])) throw new HttpError(400, 'Некорректный ID карточки');
    const fileKey = match[1];
    if (await isDeleted(getConnection(), fileKey)) throw new HttpError(404, 'Выгрузка больше недоступна');

    const before = direction === 'after' ? 0 : 3;
    const after = direction === 'before' ? 0 : 3;
    const row = await getMessageStore().readContext(fileKey, messageId, before, after, signal);
    if (!row) throw new HttpError(404, 'Сообщение отсутствует в индексе выгрузки');

    const format = message => ({
        ...formatMessage({ ...message, id: Number(message.id), text: message.text ?? '' }),
        replyToMessageId: message.replyTo === null ? null : Number(message.replyTo),
    });
    const main = format(row);
    const preview = [...main.text].slice(0, previewLength).join('');
    return {
        ...main, id: resultId + ':context:' + messageId, resultId, preview, truncated: preview.length < main.text.length,
        preceding: row.preceding.map(format), following: row.following.map(format), parents: row.parents.map(format),
    };
}

module.exports = { search, readMessage, readContext };
