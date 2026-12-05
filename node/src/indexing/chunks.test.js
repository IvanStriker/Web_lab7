const assert = require('node:assert/strict');
const { test } = require('node:test');
const { embeddingBatches } = require('./chunks');

test('embedding batches honor both token and input limits and resume at the stored position', () => {
    const limits = { batchSize: 4, batchTokens: 1024 };
    const chunks = [600, 500, 300, 225, 20, 20, 20, 20, 20].map(size => ({ ids: Array(size).fill(1) }));
    const positions = (start) => [...embeddingBatches(chunks, start, limits)]
        .map(batch => batch.map(({ position }) => position));

    assert.deepEqual(positions(0), [[0], [1, 2], [3, 4, 5, 6], [7, 8]]);
    assert.deepEqual(positions(2), [[2, 3, 4], [5, 6, 7, 8]]);
    assert.deepEqual(positions(chunks.length), []);
});
