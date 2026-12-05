const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { messageRows } = require('./message-rows');
const { createMessageStore, openMessagePool } = require('./message-store');

function message(id, text, replyTo) {
    return {
        type: 'message', id, text, reply_to_message_id: replyTo,
        from: 'Автор', date: '2026-12-05T12:00:00',
    };
}

test('message rows retain readable replies and only the noise records needed to join a thread', () => {
    const rows = messageRows([
        message(1, 'Продам'),
        message(2, 'Привет!', 1),
        message(3, ['Не продано.\n', { text: '3000 ₽' }, '\nID: 3\nКонтакт:'], 2),
        message(4, 'Спасибо!', 3),
        message(5, 'Да', 3),
        message(6, 'У метро', 999),
    ]);
    assert.deepEqual(rows.map(row => [row.message_id, row.reply_to_message_id, row.message_text]), [
        [3, 2, 'Не продано.\n3000 ₽'],
        [2, 1, null],
        [1, null, null],
        [5, 3, 'Да'],
        [6, 999, 'У метро'],
    ]);
    assert.equal(rows[0].author, 'Автор');
    assert.equal(rows[0].sent_at, '2026-12-05T12:00:00');
    assert.equal(rows[1].author, null);
    assert.equal(rows[1].sent_at, '2026-12-05T12:00:00');
    assert.equal(rows[2].sent_at, '2026-12-05T12:00:00');
});

test('message rows handle cyclic and self references', () => {
    const rows = messageRows([message(1, 'Продам Trek', 2), message(2, 'Привет', 1), message(3, '3000 ₽', 3)]);
    assert.deepEqual(rows.map(row => [row.message_id, row.reply_to_message_id]), [[1, 2], [2, 1], [3, null]]);
});

test('PostgreSQL replaces a snapshot atomically and isolates cleanup by export', {
    skip: process.env.TEST_MESSAGE_POSTGRES !== '1',
}, async () => {
    const pool = openMessagePool();
    const store = createMessageStore(pool);
    const key = randomUUID() + '.json';
    const other = randomUUID() + '.json';
    const query = file => pool.query(
        'SELECT message_id, reply_to_message_id, message_text, sent_at FROM rag.rag_messages WHERE file_key = $1 ORDER BY message_id',
        [file],
    );
    try {
        const messages = [message(1, 'Продам'), ...Array.from({ length: 510 },
            (_, i) => message(i + 2, 'Цена 3000 ₽', 1))];
        const active = () => false;
        await Promise.all([store.replace(key, messages, active), store.replace(other, messages.slice(0, 2), active)]);
        assert.equal((await query(key)).rowCount, 511);
        assert.equal((await query(key)).rows[1].reply_to_message_id, '1');
        assert.equal((await query(key)).rows[0].sent_at, '2026-12-05T12:00:00');
        const candidates = [
            { fileKey: key, source: { id: 1 } },
            { fileKey: other, source: { id: 511 } },
            { fileKey: key, source: { id: 511 } },
            { fileKey: other, source: { id: 2 } },
            { fileKey: key, source: { id: 2 } },
        ];
        const signal = new AbortController().signal;
        const rows = await store.read(candidates, 2, signal);
        assert.deepEqual(rows.map(row => row.position), [2, 3]);
        assert.equal(rows[0].text, 'Цена 3000 ₽');
        assert.equal(rows[0].author, 'Автор');
        assert.equal(rows[0].date, '2026-12-05T12:00:00');
        await assert.rejects(store.read(candidates, 2, AbortSignal.abort()), { name: 'AbortError' });
        const threads = await store.readThreads([
            { fileKey: key, source: { id: 511 } },
            { fileKey: key, source: { id: 503 } },
            { fileKey: other, source: { id: 2 } },
        ], 2, 4, signal);
        assert.deepEqual(threads.map(row => [row.position, row.id]), [[0, '511'], [1, '503']]);
        const streamedThreads = [];
        await store.readThreads([
            { fileKey: key, source: { id: 511 } },
            { fileKey: key, source: { id: 503 } },
            { fileKey: other, source: { id: 2 } },
        ], 2, 4, signal, row => streamedThreads.push(row));
        assert.deepEqual(streamedThreads, threads);
        assert.deepEqual(threads[0].following, []);
        assert.deepEqual(threads[1].following, []);
        const thread = [message(1, 'Вопрос о велосипеде'), ...Array.from({ length: 10 },
            (_, i) => message(i + 2, 'Цена 3000 ₽', 1))];
        await store.replace(key, thread, active);
        const withReplies = await store.readThreads([
            { fileKey: key, source: { id: 10 } },
            { fileKey: key, source: { id: 1 } },
            { fileKey: key, source: { id: 11 } },
            { fileKey: other, source: { id: 2 } },
        ], 2, 4, signal);
        assert.deepEqual(withReplies.map(row => [row.position, row.id]), [[0, '1'], [3, '2']]);
        assert.deepEqual(withReplies[0].matched_replies.map(row => row.id), [10, 11]);
        assert.deepEqual(withReplies[0].first_replies.map(row => row.id), [2, 3]);
        assert.deepEqual(withReplies[0].following, []);
        assert.deepEqual(withReplies[1].first_replies, []);
        assert.deepEqual(withReplies[1].following, []);
        await store.replace(key, [
            message(1, 'Вопрос о велосипеде'),
            message(2, 'Цена 3000 ₽', 1),
            message(3, 'Объявление 1'),
            message(4, 'Встреча у метро', 1),
            message(5, 'Объявление 2'),
            message(6, 'Объявление 3'),
        ], active);
        const [mixed] = await store.readThreads([
            { fileKey: key, source: { id: 2 } },
        ], 1, 4, signal);
        assert.deepEqual(mixed.matched_replies.map(row => row.id), [2]);
        assert.deepEqual(mixed.first_replies.map(row => row.id), [4]);
        assert.deepEqual(mixed.following.map(row => row.id), [3, 5]);
        await store.replace(key, [
            message(1, 'Старое объявление'),
            message(2, 'Главное сообщение'),
            message(3, 'Поздний ответ на старое объявление', 1),
            message(4, 'Ответ на неизвестное сообщение', 999),
            message(5, 'Ответ на главное сообщение', 2),
            message(6, 'Новое объявление'),
            message(7, 'Ответ на новое объявление', 6),
            message(9, 'Поздний ответ на сообщение с более ранней датой', 20),
            message(10, 'Последнее объявление'),
            { ...message(20, 'Сообщение с более ранней датой'), date: '2026-12-04T12:00:00' },
        ], active);
        const [separateThreads] = await store.readThreads([
            { fileKey: key, source: { id: 2 } },
        ], 1, 4, signal);
        assert.deepEqual(separateThreads.first_replies.map(row => row.id), [5]);
        assert.deepEqual(separateThreads.following.map(row => row.id), [6, 7, 10]);
        const context = await store.readContext(key, 7, 2, 1, signal);
        assert.equal(context.replyTo, '6');
        assert.deepEqual(context.parents.map(row => row.id), [6]);
        assert.deepEqual(context.preceding.map(row => row.id), [5, 6]);
        assert.deepEqual(context.following.map(row => row.id), [9]);
        const beforeOnly = await store.readContext(key, 7, 1, 0, signal);
        assert.deepEqual(beforeOnly.following, []);
        assert.equal(await store.readContext(other, 7, 1, 1, signal), undefined);
        await store.replace(key, messages, active);
        assert.equal((await query(key)).rowCount, 511);
        await assert.rejects(store.replace(key, undefined, active));
        assert.equal((await query(key)).rowCount, 511);
        let deleted = false;
        const cleanup = store.remove(key).then(count => {
            deleted = true;
            return count;
        });
        await cleanup;
        assert.equal(await store.replace(key, messages, () => deleted), false);
        assert.equal((await query(key)).rowCount, 0);
        assert.equal((await query(other)).rowCount, 2);
    } finally {
        await Promise.all([store.remove(key), store.remove(other)]).finally(() => pool.end());
    }
});
