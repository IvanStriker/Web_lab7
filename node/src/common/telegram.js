const { HttpError } = require('./http');

const exportKeyPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.json$/;

async function parseTelegramImport(chunks) {
    const buffers = [];
    for await (const chunk of chunks) buffers.push(chunk);
    const data = Buffer.concat(buffers);

    let document;
    try {
        document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
    } catch {
        throw new HttpError(400, 'Ожидается корректный JSON в UTF-8');
    }
    if (!Array.isArray(document?.messages)) {
        throw new HttpError(422, 'В выгрузке Telegram ожидается массив messages');
    }

    return data;
}

module.exports = { parseTelegramImport, exportKeyPattern };
