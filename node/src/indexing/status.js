const indexId = key => 'index-' + key;
const keyFromId = jobId => jobId.startsWith('index-') ? jobId.slice('index-'.length) : null;

function progressPercent(progress) {
    if (!progress?.total) return 0;
    return Math.min(99, Math.floor(100 * progress.processed / progress.total));
}

function indexingStatus(jobId, state, percent = 0) {
    const key = keyFromId(jobId);
    return key ? { key, jobId, state, percent } : null;
}

function completedStatus(jobId, result) {
    if (result?.cancelled) return indexingStatus(jobId, 'cancelled');
    if (Number.isSafeInteger(result?.processed)) return indexingStatus(jobId, 'completed', 100);
    return null;
}

function watchIndexing(events, publish) {
    function send(status) {
        if (status) publish(status);
    }

    events.on('waiting', ({ jobId }) => send(indexingStatus(jobId, 'queued')));
    events.on('delayed', ({ jobId }) => send(indexingStatus(jobId, 'queued')));
    events.on('progress', ({ jobId, data }) => {
        if (data?.stage !== 'done') send(indexingStatus(jobId, 'running', progressPercent(data)));
    });
    events.on('completed', ({ jobId, returnvalue }) => send(completedStatus(jobId, returnvalue)));
    events.on('failed', ({ jobId }) => send(indexingStatus(jobId, 'failed')));
}

async function readIndexing(queue, key) {
    const id = indexId(key);
    const state = await queue.getJobState(id);
    if (state === 'unknown') return null;
    const job = await queue.getJob(id);
    if (!job) return null;
    // The job can finish between reading its state and its stored result.
    const completed = completedStatus(id, job.returnvalue);
    if (completed) return completed;
    if (state === 'failed') return indexingStatus(id, 'failed');
    if (state === 'active' || state === 'completed') {
        return indexingStatus(id, 'running', progressPercent(job.progress));
    }
    return indexingStatus(id, 'queued');
}

module.exports = { indexId, progressPercent, watchIndexing, readIndexing };
