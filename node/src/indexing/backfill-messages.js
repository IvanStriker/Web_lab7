const storage = require('../s3/api');
const { getConnection } = require('./connection');
const { isDeleted } = require('./vectors');
const { createMessageStore, openMessagePool } = require('./message-store');

async function backfill() {
    const pool = openMessagePool();
    const redis = getConnection();
    const store = createMessageStore(pool);
    let imported = 0;
    try {
        for await (const batch of storage.list()) {
            for (const { key } of batch) {
                if (await isDeleted(redis, key)) continue;
                const { body } = await storage.read(key);
                const { messages } = JSON.parse(await body.transformToString());
                if (await store.replace(key, messages, () => isDeleted(redis, key))) imported++;
            }
        }
        console.log('Выгрузок сохранено в PostgreSQL:', imported);
    } finally {
        redis.disconnect();
        await pool.end();
    }
}

backfill().catch(error => {
    console.error('Не удалось перенести сообщения в PostgreSQL:', error.message);
    process.exitCode = 1;
});
