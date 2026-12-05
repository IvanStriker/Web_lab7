const { Worker: WorkerThread } = require('node:worker_threads');
const { Queue, QueueEvents } = require('bullmq');
const { HttpError } = require('../common/http');
const { indexId, watchIndexing, readIndexing } = require('./status');
const { queueName, getConnection, workerConnection } = require('./connection');
const vectors = require('./vectors');

const retry = { attempts: 5, backoff: { type: 'exponential', delay: 2000 } };
const workerCount = 2;
const workers = new Set();
let queue;
let started = false;

function getQueue() {
    if (!queue) {
        queue = new Queue(queueName, { connection: getConnection() });
        queue.on('error', error => console.error('Ошибка очереди индексации:', error.message));
    }
    return queue;
}

async function checkUpload(key) {
    if (await vectors.isDeleted(getConnection(), key)) {
        throw new HttpError(409, 'Выгрузка уже удалена. Выберите файл заново');
    }
}

async function enqueue(key) {
    await checkUpload(key);
    return addJob('index', key, indexId(key), {
        removeOnComplete: false, removeOnFail: false,
    });
}

async function addJob(name, key, id, retention) {
    const jobs = getQueue();
    const existing = await jobs.getJob(id);
    if (existing && await existing.isFailed()) {
        await existing.retry('failed', { resetAttemptsMade: true });
        return id;
    }
    const job = await jobs.add(name, { key }, {
        ...retry, ...retention, jobId: id,
    });
    return job.id;
}

async function remove(key) {
    const redis = getConnection();
    await vectors.markDeleted(redis, key);
    const jobs = getQueue();
    await addJob('cleanup', key, 'cleanup-' + key, {
        removeOnComplete: true, removeOnFail: false,
    });
    const job = await jobs.getJob(indexId(key));
    if (!job) return;
    for (const thread of workers) thread.postMessage({ jobId: job.id });
    try {
        await job.remove();
    } catch (error) {
        // A worker may already hold the lock. The tombstone prevents any late vector inserts.
        if (await job.isActive()) return;
        try {
            await job.remove();
        } catch {
            if (await jobs.getJob(job.id)) throw error;
        }
    }
}

async function statuses(keys) {
    if (!process.env.REDIS_URL || !keys.length) return [];
    return Promise.all(keys.map(key => readIndexing(getQueue(), key)));
}

function startWorker() {
    const thread = new WorkerThread(require.resolve('./worker'));
    workers.add(thread);
    thread.on('error', error => console.error('Сбой потока индексации:', error.message));
    thread.once('exit', code => {
        workers.delete(thread);
        console.error('Поток индексации завершился с кодом', code);
        setTimeout(startWorker, 1000);
    });
}

async function clearCompletedCheckpoints() {
    const redis = getConnection();
    const jobs = getQueue();
    for await (const key of vectors.checkpointKeys(redis)) {
        if (await jobs.getJobState(indexId(key)) === 'completed') {
            await vectors.clearCheckpoint(redis, key);
        }
    }
}

function start(publish) {
    if (!process.env.REDIS_URL || started) return;
    started = true;
    if (publish) {
        const events = new QueueEvents(queueName, { connection: workerConnection() });
        events.on('error', error => console.error('Ошибка событий индексации:', error.message));
        watchIndexing(events, publish);
    }
    clearCompletedCheckpoints().catch(error => console.error('Не удалось сверить позиции индексации', error.message));
    for (let slot = 0; slot < workerCount; slot++) startWorker();
}

module.exports = { start, checkUpload, enqueue, remove, statuses };
