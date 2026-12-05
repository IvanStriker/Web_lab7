const { parentPort, threadId } = require('node:worker_threads');
const { addAbortSignal } = require('node:stream');
const { Worker } = require('bullmq');
const storage = require('../s3/api');
const { tokenizeMessages, embeddingBatches } = require('./chunks');
const { embeddingLimits, embedBatch } = require('./embeddings');
const { progressPercent } = require('./status');
const { queueName, getConnection, workerConnection } = require('./connection');
const { createMessageStore, openMessagePool } = require('./message-store');
const vectors = require('./vectors');

const messages = createMessageStore(openMessagePool());
let indexReady;

async function indexFile(job, redis, signal, lock) {
    const { key } = job.data;
    const cancelled = () => signal.aborted || vectors.isDeleted(redis, key);
    try {
        if (await cancelled()) return { cancelled: true };
        const limits = await embeddingLimits(signal);
        const layout = 'qwen-tokens-v2/' + limits.inputTokens + '/';
        const nextPosition = await vectors.prepareCheckpoint(redis, key, layout, lock);
        if (nextPosition === null) return { cancelled: true };
        if (nextPosition === 0) await job.updateProgress({ stage: 'read', processed: 0 });
        const { body } = await storage.read(key, signal);
        const document = JSON.parse(await addAbortSignal(signal, body).transformToString());
        if (!await messages.replace(key, document.messages, cancelled)) return { cancelled: true };
        const chunks = [];
        for await (const chunk of tokenizeMessages(document.messages, limits, signal)) chunks.push(chunk);
        if (!Number.isSafeInteger(nextPosition) || nextPosition < 0 || nextPosition > chunks.length) {
            throw new Error('Сохранённая позиция не соответствует фрагментам выгрузки');
        }
        indexReady ??= vectors.ensureIndex(redis).catch(error => {
            indexReady = undefined;
            throw error;
        });
        await indexReady;
        const resumedProgress = { stage: 'embed', processed: nextPosition, total: chunks.length };
        await job.updateProgress(resumedProgress);
        let lastPercent = progressPercent(resumedProgress);
        for (const batch of embeddingBatches(chunks, nextPosition, limits)) {
            if (await cancelled()) return { cancelled: true };
            const embeddings = await embedBatch(batch.map(({ chunk }) => chunk.ids), limits, signal);
            for (const [offset, { position, chunk }] of batch.entries()) {
                if (!await vectors.saveChunk(redis, key, position, chunk, embeddings[offset], layout, lock)) {
                    return { cancelled: true };
                }
                const progress = { stage: 'embed', processed: position + 1, total: chunks.length };
                const percent = progressPercent(progress);
                if (percent !== lastPercent) {
                    await job.updateProgress(progress);
                    lastPercent = percent;
                }
            }
        }
        if (await cancelled()) return { cancelled: true };
        await job.updateProgress({ stage: 'done', processed: chunks.length, total: chunks.length });
        return await cancelled() ? { cancelled: true } : { processed: chunks.length };
    } catch (error) {
        if (await cancelled()) return { cancelled: true };
        throw error;
    }
}

const redis = getConnection();
const worker = new Worker(queueName, async (job, token, signal) => {
    if (job.name === 'cleanup') {
        await messages.remove(job.data.key);
        return vectors.removeChunks(redis, job.data.key);
    }
    if (job.name === 'index') {
        return indexFile(job, redis, signal, { key: worker.toKey(job.id + ':lock'), token });
    }
    throw new Error('Неизвестный тип задачи индексации');
}, { connection: workerConnection(), concurrency: 1, name: 'indexing-thread-' + threadId });

worker.on('error', error => console.error('Ошибка обработчика индексации:', error.message));
worker.on('failed', (job, error) => console.error('Не выполнена задача индексации', job?.id, error.message));
worker.on('completed', async (job, result) => {
    if (job.name !== 'index') return;
    try {
        if (result?.cancelled) await job.remove();
        else await vectors.clearCheckpoint(redis, job.data.key);
    } catch (error) {
        console.error('Не удалось очистить данные завершённой задачи', job.id, error.message);
    }
});

parentPort.on('message', ({ jobId }) => worker.cancelJob(jobId, 'Выгрузка удалена'));
