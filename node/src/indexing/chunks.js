const { rus } = require('stopword');
const { tokenize } = require('./embeddings');

const wordSegmenter = new Intl.Segmenter('ru', { granularity: 'word' });
const stopWords = new Set([...rus, 'спасибо', 'ок', 'ап', 'привет']);

function messageText(text) {
    if (typeof text === 'string') return text;
    if (!Array.isArray(text)) return '';
    return text.map(part => typeof part === 'string' ? part : part?.text ?? '').join('');
}

function embeddingText(text) {
    const parts = [];
    let hasWords = false;
    for (const { segment, isWordLike } of wordSegmenter.segment(text)) {
        if (isWordLike && stopWords.has(segment.normalize('NFKC').toLowerCase())) continue;
        if (isWordLike) hasWords = true;
        parts.push(segment);
    }
    return hasWords ? parts.join('').replace(/\s+/gu, ' ').trim() : '';
}

function* telegramMessages(messages) {
    for (const message of messages) {
        if (message?.type !== 'message') continue;
        if (!Number.isSafeInteger(message.id) || typeof message.date !== 'string') continue;
        const text = embeddingText(messageText(message.text));
        if (!text) continue;
        const author = message.from ?? message.actor ?? message.from_id ?? null;
        const sources = [{ id: message.id, author, date: message.date }];
        // Bound the tokenizer's HTTP payload even for oversized synthetic exports.
        for (const [part] of text.matchAll(/.{1,32768}/gsu)) yield { text: part, sources };
    }
}

function* splitTokens(message, tokens, limit) {
    const first = tokens.findIndex(token => Number.isSafeInteger(token.start));
    if (first === -1) return;
    if (tokens.length <= limit) {
        yield { ...message, ids: tokens.map(token => token.id) };
        return;
    }

    const last = tokens.findLastIndex(token => Number.isSafeInteger(token.stop)) + 1;
    const prefix = tokens.slice(0, first).map(token => token.id);
    const suffix = tokens.slice(last).map(token => token.id);
    const content = tokens.slice(first, last);
    const capacity = limit - prefix.length - suffix.length;
    const bytes = Buffer.from(message.text);
    for (let start = 0; start < content.length;) {
        let end = Math.min(start + capacity, content.length);
        // Byte-level BPE can produce several tokens with overlapping offsets for one character.
        while (end > start && end < content.length && content[end - 1].stop > content[end].start) end--;
        if (end <= start) throw new Error('Лимит токенов слишком мал для фрагмента Qwen');
        const text = bytes.subarray(content[start].start, content[end - 1].stop).toString('utf8');
        yield { text, sources: message.sources, ids: [...prefix, ...content.slice(start, end).map(token => token.id), ...suffix] };
        start = end;
    }
}

async function* tokenizeMessages(messages, limits, signal) {
    let batch = [];
    // The tokenizer also enforces max_client_batch_size. Four bounds its request body.
    const tokenizerBatchSize = Math.min(limits.batchSize, 4);
    for (const message of telegramMessages(messages)) {
        batch.push(message);
        if (batch.length === tokenizerBatchSize) {
            yield* tokenizeGroup(batch, limits, signal);
            batch = [];
        }
    }
    if (batch.length) yield* tokenizeGroup(batch, limits, signal);
}

async function* tokenizeGroup(messages, limits, signal) {
    const sequences = await tokenize(messages.map(message => message.text), signal);
    for (const [position, message] of messages.entries()) {
        yield* splitTokens(message, sequences[position], limits.inputTokens);
    }
}

function* embeddingBatches(chunks, position, limits) {
    let batch = [];
    let longest = 0;
    for (; position < chunks.length; position++) {
        const chunk = chunks[position];
        // TEI's ONNX backend pads every sequence in a batch to the longest one.
        const paddedTokens = Math.max(longest, chunk.ids.length) * (batch.length + 1);
        if (batch.length === limits.batchSize || paddedTokens > limits.batchTokens) {
            yield batch;
            batch = [];
            longest = 0;
        }
        batch.push({ position, chunk });
        longest = Math.max(longest, chunk.ids.length);
    }
    if (batch.length) yield batch;
}

module.exports = { messageText, embeddingText, tokenizeMessages, embeddingBatches };
