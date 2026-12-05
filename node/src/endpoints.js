const { createHash, randomUUID, timingSafeEqual } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const backend = require('./common/backend');
const { HttpError, readJson, json } = require('./common/http');
const { readUploadChunks, createProgressReporter, parseCsvImport, sendCsvBatch, exportCsv } = require('./common/transfers');
const { parseTelegramImport } = require('./common/telegram');
const catalog = require('./common/telegram-catalog');
const { broadcast, sendProgress, connect, iceServers } = require('./common/webrtc');
const storage = require('./s3/api');
const indexing = require('./indexing/queue');
const rag = require('./rag/search');

const fileLimit = 20 * 1024 * 1024;
const activeImportLimit = 4;
const exportLimit = 4;

const acceptedEvents = new Set();
const importingOwners = new Set();
const activeExports = new Set();
const telegramMutations = new Map();

async function handleStudentChanges(req, res) {
    const supplied = Buffer.from(req.headers.authorization || '');
    const expected = Buffer.from('Bearer ' + backend.relaySecret);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        throw new HttpError(403, 'Служебное подключение');
    }
    const event = await readJson(req);
    if (!event?.eventId || !['created', 'updated', 'deleted', 'imported', 'uploaded', 'downloaded'].includes(event.action)) {
        throw new HttpError(400, 'Некорректное событие');
    }
    if (event.action === 'downloaded') return res.writeHead(204).end();
    if (!acceptedEvents.has(event.eventId)) {
        acceptedEvents.add(event.eventId);
        if (acceptedEvents.size > 2000) acceptedEvents.delete(acceptedEvents.values().next().value);
        if (Date.now() - Date.parse(event.at) < 60000) broadcast({ type: 'audit', event });
    }
    res.writeHead(204).end();
}

async function handleLiveConnection(req, res) {
    const auth = await backend.authenticate(req);
    await connect(req, res, auth, backend.java);
}

async function handleIceServers(req, res) {
    await backend.authenticate(req);
    json(res, iceServers);
}

async function handleNotFound(req) {
    await backend.authenticate(req);
    throw new HttpError(404, 'Маршрут не найден');
}

function transferContext(req, auth) {
    const params = new URL(req.url, 'http://journal').searchParams;
    const entity = params.get('entity') || 'students';
    if (entity !== 'students' && entity !== 'users') throw new HttpError(400, 'Неизвестный тип CSV');
    const report = createProgressReporter(
        req.headers['x-transfer-id'],
        (id, percent) => sendProgress(auth.owner, id, percent),
    );
    return { params, entity, report };
}

async function handleExport(req, res) {
    const auth = await backend.authenticate(req);
    const { entity, report } = transferContext(req, auth);
    if (entity === 'users' && !auth.admin) throw new HttpError(403, 'Требуется роль ADMIN');
    if (activeExports.size >= exportLimit || activeExports.has(auth.owner)) {
        throw new HttpError(429, 'Слишком много одновременных выгрузок');
    }
    activeExports.add(auth.owner);
    try {
        await exportCsv(res, auth, entity, report, backend.java);
    } finally {
        activeExports.delete(auth.owner);
    }
}

async function handleImport(req, res) {
    const auth = await backend.authenticate(req);
    const { params, entity, report } = transferContext(req, auth);
    if (!auth.admin) throw new HttpError(403, 'Требуется роль ADMIN');
    if (importingOwners.size >= activeImportLimit || importingOwners.has(auth.owner)) {
        throw new HttpError(429, 'Дождитесь завершения текущего задания');
    }
    const maxBytes = entity === 'users' ? 256 * 1024 : fileLimit;
    const limitMessage = entity === 'users' ? 'Предел CSV — 256 КиБ' : 'Предел CSV — 20 МиБ';
    if (Number(req.headers['content-length']) > maxBytes) throw new HttpError(413, limitMessage);
    const allowEditing = params.get('allowEditing') === 'true';
    importingOwners.add(auth.owner);
    try {
        const users = entity === 'users';
        const chunks = readUploadChunks(req, {
            maxBytes,
            limitMessage: 'Превышен допустимый размер CSV',
            report,
        });
        const batch = await parseCsvImport(chunks, { users, allowEditing });
        const result = await sendCsvBatch(batch, {
            java: backend.java, relaySecret: backend.relaySecret, authorization: auth.authorization, users, allowEditing,
        });
        json(res, result);
    } finally {
        importingOwners.delete(auth.owner);
    }
}

async function telegramAdmin(req) {
    const auth = await backend.authenticate(req);
    if (!auth.admin) throw new HttpError(403, 'Требуется роль ADMIN');
    return auth;
}

function telegramKey(req) {
    const key = new URL(req.url, 'http://node').searchParams.get('key') ?? '';
    if (!storage.exportKeyPattern.test(key)) throw new HttpError(400, 'Укажите ключ выгрузки в параметре key');
    return key;
}

function uploadKey(owner, transferId, data) {
    if (!storage.exportKeyPattern.test(transferId + '.json')) return randomUUID() + '.json';
    const digest = createHash('sha256').update(`${owner}:${transferId}:`).update(data).digest('hex');
    return digest.slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') + '.json';
}

async function mutateTelegramFile(key, action) {
    const previous = telegramMutations.get(key) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(action);
    telegramMutations.set(key, current);
    try {
        return await current;
    } finally {
        if (telegramMutations.get(key) === current) telegramMutations.delete(key);
    }
}

async function handleTelegramImport(req, res) {
    const auth = await telegramAdmin(req);
    const limitMessage = 'Предел Telegram JSON — 20 МиБ';
    if (Number(req.headers['content-length']) > fileLimit) throw new HttpError(413, limitMessage);

    const report = createProgressReporter(
        req.headers['x-transfer-id'],
        (id, percent) => sendProgress(auth.owner, id, percent, 'tg-progress'),
    );
    const chunks = readUploadChunks(req, { maxBytes: fileLimit, limitMessage, report });
    const data = await parseTelegramImport(chunks);
    await catalog.ensureCatalog(auth);
    const key = uploadKey(auth.owner, req.headers['x-transfer-id'], data);
    const jobId = await mutateTelegramFile(key, async () => {
        await indexing.checkUpload(key);
        await storage.create(key, data, auth.username);
        await catalog.record('uploaded', key, auth);
        return indexing.enqueue(key);
    });
    json(res, { bucket: storage.bucket, key, jobId }, 201);
}

async function handleTelegramExport(req, res) {
    await telegramAdmin(req);
    const key = telegramKey(req);
    const { body, size } = await storage.read(key);
    const headers = {
        'Content-Type': 'application/json',
        'Content-Disposition': 'attachment; filename="' + key + '"',
        'Cache-Control': 'no-store',
    };
    if (size !== undefined) headers['Content-Length'] = size;
    res.writeHead(200, headers);
    await pipeline(body, res);
}

async function handleTelegramList(req, res) {
    const auth = await telegramAdmin(req);
    await catalog.ensureCatalog(auth);
    const { search } = new URL(req.url, 'http://node');
    const response = await backend.java('/telegram-files' + search, auth.authorization);
    const page = await response.json();
    try {
        const statuses = await indexing.statuses(page.items.map(row => row.key));
        page.items = page.items.map((row, index) => ({ ...row, indexing: statuses[index] }));
    } catch (error) {
        console.error('Не удалось прочитать статусы индексации', error.name);
    }
    json(res, page);
}

async function handleTelegramDelete(req, res) {
    const auth = await telegramAdmin(req);
    const key = telegramKey(req);
    await catalog.ensureCatalog(auth);
    await mutateTelegramFile(key, async () => {
        if (await catalog.contains(key, auth)) {
            await storage.delete(key);
            await indexing.remove(key);
            await catalog.record('deleted', key, auth);
        }
    });
    res.writeHead(204).end();
}

function responseSignal(res) {
    const controller = new AbortController();
    res.once('close', () => {
        if (!res.writableEnded) controller.abort();
    });
    return controller.signal;
}

async function handleRagSearch(req, res) {
    const signal = responseSignal(res);
    await backend.authenticate(req);
    const input = await readJson(req);
    if (!req.headers.accept?.split(',').some(value => value.trim() === 'application/x-ndjson')) {
        return json(res, { matches: await rag.search(input, signal) });
    }

    const emit = event => {
        if (signal.aborted) return;
        if (!res.headersSent) {
            res.writeHead(200, {
                'Content-Type': 'application/x-ndjson; charset=utf-8',
                'Cache-Control': 'no-store',
                'X-Accel-Buffering': 'no',
            });
        }
        res.write(JSON.stringify(event) + '\n');
    };

    try {
        await rag.search(input, signal, emit);
        emit({ type: 'done' });
    } catch (error) {
        if (signal.aborted) return;
        if (!res.headersSent) throw error;
        if (!(error instanceof HttpError)) console.error(error.name, 'RAG search failed');
        emit({ type: 'error', message: error instanceof HttpError ? error.message : 'Не удалось найти сообщения' });
    }
    res.end();
}

async function handleRagMessage(req, res) {
    const signal = responseSignal(res);
    await backend.authenticate(req);
    const id = new URL(req.url, 'http://node').searchParams.get('id');
    json(res, await rag.readMessage(id, signal));
}

module.exports = {
    handleStudentChanges,
    handleLiveConnection,
    handleIceServers,
    handleImport,
    handleExport,
    handleTelegramImport,
    handleTelegramExport,
    handleTelegramList,
    handleTelegramDelete,
    handleRagSearch,
    handleRagMessage,
    handleNotFound,
};
