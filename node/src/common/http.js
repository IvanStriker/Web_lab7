class HttpError extends Error {
    constructor(status, message, record) {
        super(message);
        this.status = status;
        this.record = record;
    }
}

async function readJson(req) {
    const chunks = [];
    let length = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        if ((length += chunk.length) > 65536) throw new HttpError(413, 'Слишком большой запрос');
        chunks.push(chunk);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        throw new HttpError(400, 'Ожидается JSON');
    }
}

function json(res, body, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
}

module.exports = { HttpError, readJson, json };
