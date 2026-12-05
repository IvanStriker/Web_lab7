const { dimension } = require('./embeddings');

const index = 'rag:chunks';
const chunks = 'rag:chunk:';
const checkpoints = 'rag:indexing-checkpoints';
const deleted = key => 'rag:deleted:' + key;
const members = key => 'rag:file-chunks:' + key;
const chunkKey = (key, position) => chunks + key + ':' + position;

async function ensureIndex(redis) {
    try {
        await redis.call('FT.CREATE', index, 'ON', 'HASH', 'PREFIX', 1, chunks, 'SCHEMA',
            'fileKey', 'TAG', 'embedding', 'VECTOR', 'HNSW', 6,
            'TYPE', 'FLOAT32', 'DIM', dimension, 'DISTANCE_METRIC', 'COSINE');
    } catch (error) {
        if (!/Index already exists/i.test(error.message)) throw error;
    }
}

const putChunk = `
    if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
    if redis.call('GET', KEYS[5]) ~= ARGV[6] then return -1 end
    redis.call('SADD', KEYS[3], KEYS[2])
    redis.call('HSET', KEYS[2], 'fileKey', ARGV[1], 'text', ARGV[2], 'sources', ARGV[3], 'embedding', ARGV[4])
    redis.call('HSET', KEYS[4], ARGV[1], ARGV[5])
    return 1
`;

async function saveChunk(redis, key, position, chunk, embedding, layout, lock) {
    const saved = await redis.eval(putChunk, 5, deleted(key), chunkKey(key, position), members(key),
        checkpoints, lock.key, key, chunk.text, JSON.stringify(chunk.sources), embedding,
        layout + (position + 1), lock.token);
    if (saved === -1) throw new Error('Воркер потерял блокировку задачи индексации');
    return saved === 1;
}

function clearCheckpoint(redis, key) {
    return redis.hdel(checkpoints, key);
}

async function* checkpointKeys(redis) {
    let cursor = '0';
    do {
        const [next, entries] = await redis.hscan(checkpoints, cursor, 'COUNT', 100);
        for (let i = 0; i < entries.length; i += 2) yield entries[i];
        cursor = next;
    } while (cursor !== '0');
}

const unlinkBatch = `
    local entries = redis.call('SPOP', KEYS[1], 128)
    if #entries > 0 then redis.call('UNLINK', unpack(entries)) end
`;

const removeBatch = unlinkBatch + `
    return #entries
`;

const resetBatch = `
    if redis.call('EXISTS', KEYS[2]) == 1 then return -2 end
    if redis.call('GET', KEYS[3]) ~= ARGV[1] then return -1 end
` + unlinkBatch + `
    if #entries < 128 then redis.call('HSET', KEYS[4], ARGV[2], ARGV[3]) end
    return #entries
`;

async function prepareCheckpoint(redis, key, layout, lock) {
    const checkpoint = await redis.hget(checkpoints, key);
    if (checkpoint?.startsWith(layout)) return Number(checkpoint.slice(layout.length));

    // Positions from the old byte-based layout refer to different chunks.
    let removed;
    do {
        removed = await redis.eval(resetBatch, 4, members(key), deleted(key), lock.key, checkpoints,
            lock.token, key, layout + '0');
        if (removed === -2) return null;
        if (removed === -1) throw new Error('Воркер потерял блокировку задачи индексации');
    } while (removed === 128);
    return 0;
}

function markDeleted(redis, key) {
    return redis.set(deleted(key), '1');
}

async function isDeleted(redis, key) {
    return (await redis.exists(deleted(key))) === 1;
}

async function deletedFiles(redis, keys) {
    if (!keys.length) return new Set();
    const markers = await redis.mget(...keys.map(deleted));
    return new Set(keys.filter((_, position) => markers[position] !== null));
}

async function removeChunks(redis, key) {
    let removed = 0;
    let batch;
    do {
        batch = await redis.eval(removeBatch, 1, members(key));
        removed += batch;
    } while (batch === 128);
    await clearCheckpoint(redis, key);
    return removed;
}

module.exports = {
    index, chunks, ensureIndex, saveChunk, prepareCheckpoint, clearCheckpoint, checkpointKeys, markDeleted, isDeleted, deletedFiles,
    removeChunks,
};
