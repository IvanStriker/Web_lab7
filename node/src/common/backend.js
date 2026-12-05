const { createPublicKey, verify } = require('node:crypto');
const { HttpError } = require('./http');

const backend = (process.env.BACKEND_URL || 'http://backend:8080').replace(/\/$/, '');
const relaySecret = process.env.JOURNAL_RELAY_SECRET || 'lab6-local-only';

async function java(path, authorization, options = {}) {
    const timeout = AbortSignal.timeout(options.timeout ?? 8000);
    const response = await fetch(backend + '/api' + path, {
        ...options,
        headers: { Authorization: authorization || '', ...options.headers },
        signal: options.signal
            ? AbortSignal.any([options.signal, timeout])
            : timeout,
    });
    if (!response.ok) {
        if (response.status < 500 && (
            /^\/journal-support\/(csv|users-csv)\?/.test(path) || /^\/telegram-files(?:[/?]|$)/.test(path)
        )) {
            const error = await response.json().catch(() => null);
            const details = Object.values(error?.details || {});
            throw new HttpError(response.status, [error?.error || 'Java API: HTTP ' + response.status, ...details].join(' · '));
        }
        await response.body?.cancel();
        throw new HttpError(response.status, 'Java API: HTTP ' + response.status);
    }
    return response;
}

async function authenticate(req) {
    const authorization = req.headers.authorization || '';
    const match = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(authorization);
    if (!match) throw new HttpError(401, 'Требуется access JWT');
    let claims;
    try {
        const [header, payload] = match.slice(1, 3).map(part => JSON.parse(Buffer.from(part, 'base64url')));
        if (header?.alg !== 'RS256' || !payload || typeof payload !== 'object') throw new Error();
        claims = payload;
    } catch {
        throw new HttpError(401, 'Некорректный JWT');
    }
    const key = await (await java('/journal-support/verification-key')).text();
    const publicKey = createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' });
    if (!verify('sha256', Buffer.from(match[1] + '.' + match[2]), publicKey, Buffer.from(match[3], 'base64url')) ||
        claims.type !== 'access' || !Number.isSafeInteger(claims.uid) ||
        !Number.isSafeInteger(claims.exp) || claims.exp * 1000 <= Date.now()) {
        throw new HttpError(401, 'Недействительный access JWT');
    }
    const user = await (await java('/auth/me', authorization)).json();
    return { authorization, owner: claims.uid, expires: claims.exp * 1000, admin: user.role === 'ADMIN', username: user.username };
}

module.exports = { authenticate, java, relaySecret };
