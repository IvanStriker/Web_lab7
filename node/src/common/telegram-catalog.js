const backend = require('./backend');
const storage = require('../s3/api');

const path = '/telegram-files/internal';
let migration;

function request(route, auth, method = 'GET', body) {
    return backend.java(path + route, auth.authorization, {
        method,
        headers: { 'X-Journal-Secret': backend.relaySecret, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

async function importLegacy(auth) {
    const response = await request('/migration', auth);
    if ((await response.json()).complete) return;
    for await (const files of storage.list()) {
        if (files.length) await request('/migration', auth, 'POST', { files, complete: false });
    }
    await request('/migration', auth, 'POST', { files: [], complete: true });
}

function ensureCatalog(auth) {
    migration ??= importLegacy(auth).catch(error => {
        migration = undefined;
        throw error;
    });
    return migration;
}

function record(action, key, auth) {
    return request('/events', auth, 'POST', { action, key });
}

async function contains(key, auth) {
    const response = await request('/entry?' + new URLSearchParams({ key }), auth);
    return (await response.json()).present;
}

module.exports = { ensureCatalog, record, contains };
