const { HttpError } = require('../common/http');

const dimension = 1024;
const queryInstruction = 'Given a user question, retrieve relevant Telegram marketplace messages that answer the question.';

async function request(path, signal, data) {
    const endpoint = new URL(path, process.env.QWEN_EMBEDDINGS_URL || 'http://qwen_embeddings:80');
    const response = await fetch(endpoint, {
        ...(data === undefined ? {} : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    });
    if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 429) throw new HttpError(429, 'Сервис поиска занят. Попробуйте чуть позже');
        throw new Error('Сервис эмбеддингов отклонил запрос ' + path + ': HTTP ' + response.status);
    }
    return response.json();
}

async function embeddingLimits(signal) {
    const info = await request('/info', signal);
    const { max_input_length: inputTokens, max_batch_tokens: batchTokens, max_client_batch_size: batchSize } = info;
    if (![inputTokens, batchTokens, batchSize].every(value => Number.isSafeInteger(value) && value > 0)) {
        throw new Error('Сервис эмбеддингов вернул некорректные лимиты');
    }
    return { inputTokens: Math.min(inputTokens, batchTokens), batchTokens, batchSize };
}

async function tokenize(texts, signal) {
    const sequences = await request('/tokenize', signal, { inputs: texts, add_special_tokens: true });
    if (!Array.isArray(sequences) || sequences.length !== texts.length ||
        !sequences.every(sequence => Array.isArray(sequence) && sequence.length &&
            sequence.every(token => Number.isSafeInteger(token?.id) && token.id >= 0))) {
        throw new Error('Токенизатор Qwen вернул некорректные токены');
    }
    return sequences;
}

async function embedBatch(inputs, limits, signal) {
    if (!inputs.length || inputs.length > limits.batchSize ||
        inputs.some(ids => !ids.length || ids.length > limits.inputTokens) ||
        Math.max(...inputs.map(ids => ids.length)) * inputs.length > limits.batchTokens) {
        throw new Error('Батч эмбеддингов превышает лимит TEI');
    }
    const embeddings = await request('/embed', signal, { inputs, truncate: false });
    if (!Array.isArray(embeddings) || embeddings.length !== inputs.length) {
        throw new Error('Сервис эмбеддингов вернул неверное число векторов');
    }
    return embeddings.map(toBuffer);
}

async function embedQuery(query, signal) {
    const limits = await embeddingLimits(signal);
    const [tokens] = await tokenize([`Instruct: ${queryInstruction}\nQuery: ${query}`], signal);
    if (tokens.length > limits.inputTokens) {
        throw new HttpError(400, 'Запрос слишком длинный. Сократите его и повторите поиск');
    }
    const [embedding] = await embedBatch([tokens.map(token => token.id)], limits, signal);
    return embedding;
}

function toBuffer(embedding) {
    if (!Array.isArray(embedding) || embedding.length !== dimension || !embedding.every(Number.isFinite)) {
        throw new Error('Сервис эмбеддингов вернул вектор некорректной размерности');
    }
    const buffer = Buffer.alloc(dimension * 4);
    embedding.forEach((value, index) => buffer.writeFloatLE(value, index * 4));
    return buffer;
}

module.exports = { dimension, embeddingLimits, tokenize, embedBatch, embedQuery };
