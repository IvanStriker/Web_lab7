const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { parse } = require('csv-parse');
const { stringify } = require('csv-stringify');

const { HttpError } = require('./http');

const studentColumns = ['id', 'name', 'group', 'dormitory', 'room', 'moveinDate', 'country', 'notes', 'revision'];
const userColumns = ['username', 'email', 'role', 'password'];
const numbers = ['id', 'dormitory', 'room'];

async function* snapshotLines(body) {
    let pending = '';
    for await (const chunk of Readable.fromWeb(body).setEncoding('utf8')) {
        const lines = (pending + chunk).split('\n');
        pending = lines.pop();
        yield* lines;
    }
    if (pending) throw new Error('Неполная строка снимка');
}

function parseStudent(row, allowEditing, record) {
    const { revision, ...student } = row;
    for (const field of numbers) {
        if (student[field] === '' && field !== 'id') student[field] = null;
        else if (/^\d+$/.test(student[field]) && Number(student[field]) <= 2147483647) {
            student[field] = Number(student[field]);
        } else throw new HttpError(422, 'Некорректное число в ' + field, record);
    }
    for (const field of ['moveinDate', 'country', 'notes']) student[field] ||= null;
    return { student, revision: allowEditing && revision ? revision : null };
}

function parseUser(row, record) {
    const { username, email, password } = row;
    const role = row.role.trim();
    if (!['ADMIN', 'USER'].includes(role)) throw new HttpError(422, 'Ожидается роль ADMIN или USER', record);
    return { username: username.trim(), email: email.trim(), password: password || null, role };
}

async function* readUploadChunks(req, { maxBytes, limitMessage, report }) {
    const total = Number(req.headers['content-length']);
    let bytes = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > maxBytes) throw new HttpError(413, limitMessage);
        report(bytes, total);
        yield chunk;
    }
}

function createProgressReporter(id, send) {
    let lastPercent = -1;
    return (done, total) => {
        if (typeof id !== 'string' || id.length !== 36 || !(total > 0)) return;
        const percent = Math.min(100, Math.floor(100 * done / total));
        if (percent > lastPercent) {
            lastPercent = percent;
            send(id, percent);
        }
    };
}

async function* decodeUtf8(chunks) {
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

    function decode(chunk, stream) {
        try {
            return decoder.decode(chunk, { stream });
        } catch {
            throw new HttpError(422, 'CSV должен быть в корректной кодировке UTF-8');
        }
    }

    for await (const chunk of chunks) yield decode(chunk, true);
    yield decode(undefined, false);
}

async function parseCsvImport(chunks, { users, allowEditing }) {
    const columns = users ? userColumns : studentColumns;
    const maxRows = users ? 100 : 20000;
    const parser = parse({
        bom: true,
        max_record_size: 16384,
        skip_empty_lines: true,
        columns: header => {
            if (header.length !== columns.length || new Set(header).size !== columns.length ||
                header.some(name => !columns.includes(name))) {
                throw new HttpError(422, 'Ожидаются заголовки: ' + columns.join(','));
            }
            return header;
        },
    });
    const batch = [];
    const seen = new Set();
    try {
        await pipeline(decodeUtf8(chunks), parser, async rows => {
            for await (const row of rows) {
                const record = batch.length + 2;
                if (batch.length >= maxRows) throw new HttpError(422, 'Предел CSV — ' + maxRows + ' записей', record);
                const data = users ? parseUser(row, record) : parseStudent(row, allowEditing, record);
                const key = users ? data.username : data.student.id;
                if (seen.has(key)) throw new HttpError(409, 'Дубликат в CSV: ' + key, record);
                seen.add(key);
                batch.push(data);
            }
        });
    } catch (error) {
        if (error.code?.startsWith('CSV_')) throw new HttpError(422, 'Некорректный формат CSV', error.records + 2);
        throw error;
    }
    if (!batch.length) throw new HttpError(422, 'В CSV нет записей');
    return batch;
}

async function sendCsvBatch(batch, { java, relaySecret, authorization, users, allowEditing }) {
    const endpoint = users ? '/journal-support/users-csv' : '/journal-support/csv';
    const response = await java(endpoint + '?allowEditing=' + allowEditing, authorization, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Journal-Secret': relaySecret },
        body: JSON.stringify(batch),
        timeout: users ? 120000 : 60000,
    });
    const { saved } = await response.json();
    return { saved, unchanged: batch.length - saved };
}

async function* snapshotRecords(lines, total, report) {
    let count = 0;
    for await (const line of lines) {
        yield JSON.parse(line);
        report(++count, total);
    }
    if (count !== total) throw new Error('Неполный снимок');
}

function createCsvFormatter(users) {
    return stringify({ header: true, columns: users ? userColumns : studentColumns });
}

async function exportCsv(res, { authorization }, entity, report, java) {
    const users = entity === 'users';
    const endpoint = users ? '/journal-support/users-csv' : '/journal-support/csv';
    const disconnect = new AbortController();
    const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(10 * 60 * 1000)]);
    const abort = () => disconnect.abort();
    res.on('close', abort);
    try {
        const response = await java(endpoint, authorization, { signal, timeout: 600000 });
        const lines = snapshotLines(response.body);
        const first = await lines.next();
        if (first.done || !/^\d+$/.test(first.value)) throw new Error('Нет размера снимка');
        const total = Number(first.value);
        res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="' + entity + '.csv"',
            'Cache-Control': 'no-store',
            'X-Accel-Buffering': 'no',
            'X-CSV-Total-Rows': String(total),
        });
        await pipeline(snapshotRecords(lines, total, report), createCsvFormatter(users), res, { signal });
    } finally {
        disconnect.abort();
        res.off('close', abort);
    }
}

module.exports = { readUploadChunks, createProgressReporter, parseCsvImport, sendCsvBatch, exportCsv };
