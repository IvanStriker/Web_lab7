const { Pool, Query } = require('pg');
const { messageRows } = require('./message-rows');

const batchSize = 500;

const insert = `
    INSERT INTO rag.rag_messages (file_key, message_id, reply_to_message_id, author, sent_at, message_text)
    SELECT $1, message_id, reply_to_message_id, author, sent_at, message_text
    FROM jsonb_to_recordset($2::jsonb) AS message(
        message_id bigint, reply_to_message_id bigint, author text, sent_at text, message_text text
    )
`;

const selectMessages = `
    SELECT requested.position::integer - 1 AS position, message.message_text AS text,
           message.author, message.sent_at AS date
    FROM unnest($1::text[], $2::bigint[]) WITH ORDINALITY AS requested(file_key, message_id, position)
    JOIN rag.rag_messages AS message USING (file_key, message_id)
    WHERE message.message_text IS NOT NULL
    ORDER BY requested.position
    LIMIT $3
`;

const selectThreads = `
    WITH candidates AS (
        SELECT requested.position, message.file_key, message.message_id,
               COALESCE(parent.message_id, message.message_id) AS root_id
        FROM unnest($1::text[], $2::bigint[]) WITH ORDINALITY AS requested(file_key, message_id, position)
        JOIN rag.rag_messages AS message USING (file_key, message_id)
        LEFT JOIN rag.rag_messages AS parent
            ON parent.file_key = message.file_key AND parent.message_id = message.reply_to_message_id
            AND parent.message_text IS NOT NULL
        WHERE message.message_text IS NOT NULL
    ), selected AS (
        SELECT file_key, root_id, min(position) AS position
        FROM candidates
        GROUP BY file_key, root_id
        ORDER BY min(position)
        LIMIT $3
    )
    SELECT selected.position::integer - 1 AS position, root.message_id AS id,
           root.message_text AS text, root.author, root.sent_at AS date,
           matched.replies AS matched_replies, first_replies.replies AS first_replies, following.messages AS following
    FROM selected
    JOIN rag.rag_messages AS root ON root.file_key = selected.file_key AND root.message_id = selected.root_id
    CROSS JOIN LATERAL (
        SELECT COALESCE(jsonb_agg(to_jsonb(reply) ORDER BY reply.position), '[]'::jsonb) AS replies
        FROM (
            SELECT message.message_id AS id, message.message_text AS text, message.author,
                   message.sent_at AS date, candidate.position
            FROM candidates AS candidate
            JOIN rag.rag_messages AS message USING (file_key, message_id)
            WHERE candidate.file_key = selected.file_key AND candidate.root_id = selected.root_id
                AND candidate.message_id <> selected.root_id
            ORDER BY candidate.position
            LIMIT $4
        ) AS reply
    ) AS matched
    CROSS JOIN LATERAL (
        SELECT COALESCE(jsonb_agg(to_jsonb(reply) ORDER BY reply.date, reply.id), '[]'::jsonb) AS replies
        FROM (
            SELECT message_id AS id, message_text AS text, author, sent_at AS date
            FROM rag.rag_messages
            WHERE file_key = selected.file_key AND reply_to_message_id = selected.root_id
                AND message_text IS NOT NULL AND message_id <> root.message_id
                AND NOT EXISTS (
                    SELECT FROM jsonb_array_elements(matched.replies) AS hit
                    WHERE (hit->>'id')::bigint = message_id
                )
            ORDER BY sent_at, message_id
            LIMIT $4 - jsonb_array_length(matched.replies)
        ) AS reply
    ) AS first_replies
    CROSS JOIN LATERAL (
        SELECT COALESCE(jsonb_agg(to_jsonb(next_message) ORDER BY next_message.date, next_message.id), '[]'::jsonb) AS messages
        FROM (
            SELECT message.message_id AS id, message.message_text AS text, message.author, message.sent_at AS date
            FROM rag.rag_messages AS message
            WHERE message.file_key = root.file_key AND message.message_text IS NOT NULL
                AND (message.sent_at, message.message_id) > (root.sent_at, root.message_id)
                AND (
                    message.reply_to_message_id IS NULL
                    OR EXISTS (
                        SELECT 1 FROM rag.rag_messages AS parent
                        WHERE parent.file_key = message.file_key AND parent.message_id = message.reply_to_message_id
                            AND (parent.sent_at, parent.message_id) > (root.sent_at, root.message_id)
                    )
                )
            ORDER BY message.sent_at, message.message_id
            LIMIT $4 - jsonb_array_length(matched.replies) - jsonb_array_length(first_replies.replies)
        ) AS next_message
    ) AS following
    ORDER BY selected.position
`;

const selectContext = `
    SELECT anchor.message_id AS id, anchor.message_text AS text, anchor.author, anchor.sent_at AS date,
           anchor.reply_to_message_id AS "replyTo",
           COALESCE(previous.messages, '[]'::jsonb) AS preceding,
           COALESCE(next.messages, '[]'::jsonb) AS following,
           COALESCE(parent.messages, '[]'::jsonb) AS parents
    FROM rag.rag_messages AS anchor
    CROSS JOIN LATERAL (
        SELECT jsonb_agg(to_jsonb(row) ORDER BY row.date, row.id) AS messages
        FROM (
            SELECT message_id AS id, message_text AS text, author, sent_at AS date,
                   reply_to_message_id AS "replyTo"
            FROM rag.rag_messages
            WHERE file_key = anchor.file_key AND message_text IS NOT NULL
              AND (sent_at, message_id) < (anchor.sent_at, anchor.message_id)
            ORDER BY sent_at DESC, message_id DESC
            LIMIT $3
        ) AS row
    ) AS previous
    CROSS JOIN LATERAL (
        SELECT jsonb_agg(to_jsonb(row) ORDER BY row.date, row.id) AS messages
        FROM (
            SELECT message_id AS id, message_text AS text, author, sent_at AS date,
                   reply_to_message_id AS "replyTo"
            FROM rag.rag_messages
            WHERE file_key = anchor.file_key AND message_text IS NOT NULL
              AND (sent_at, message_id) > (anchor.sent_at, anchor.message_id)
            ORDER BY sent_at, message_id
            LIMIT $4
        ) AS row
    ) AS next
    CROSS JOIN LATERAL (
        WITH RECURSIVE chain AS (
            SELECT message_id, message_text, author, sent_at, reply_to_message_id, 1 AS depth,
                   ARRAY[anchor.message_id, message_id] AS visited
            FROM rag.rag_messages
            WHERE file_key = anchor.file_key AND message_id = anchor.reply_to_message_id
            UNION ALL
            SELECT p.message_id, p.message_text, p.author, p.sent_at, p.reply_to_message_id,
                   chain.depth + 1, chain.visited || p.message_id
            FROM chain
            JOIN rag.rag_messages AS p ON p.file_key = anchor.file_key AND p.message_id = chain.reply_to_message_id
            WHERE NOT p.message_id = ANY(chain.visited) AND chain.depth < 4
        )
        SELECT jsonb_agg(jsonb_build_object(
            'id', message_id, 'text', message_text, 'author', author, 'date', sent_at,
            'replyTo', reply_to_message_id
        ) ORDER BY depth DESC) AS messages FROM chain
    ) AS parent
    WHERE anchor.file_key = $1 AND anchor.message_id = $2
`;

function createMessageStore(pool) {
    async function transaction(work) {
        const client = await pool.connect();
        let discard = false;
        try {
            await client.query('BEGIN');
            const result = await work(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            try {
                await client.query('ROLLBACK');
            } catch {
                discard = true;
            }
            throw error;
        } finally {
            client.release(discard);
        }
    }

    return {
        read(matches, limit, signal) {
            return readCandidates(selectMessages, matches, [limit], signal);
        },
        readThreads(matches, limit, replyLimit, signal, onRow) {
            return readCandidates(selectThreads, matches, [limit, replyLimit], signal, onRow);
        },
        async readContext(fileKey, id, before, after, signal) {
            signal.throwIfAborted();
            const { rows } = await pool.query(selectContext, [fileKey, id, before, after]);
            signal.throwIfAborted();
            return rows[0];
        },
        replace(key, messages, cancelled) {
            return withFile(key, async client => {
                if (await cancelled()) return false;
                await client.query('DELETE FROM rag.rag_messages WHERE file_key = $1', [key]);
                const rows = messageRows(messages);
                for (let offset = 0; offset < rows.length; offset += batchSize) {
                    await client.query(insert, [key, JSON.stringify(rows.slice(offset, offset + batchSize))]);
                }
                return true;
            });
        },
        remove(key) {
            return withFile(key, async client => {
                const result = await client.query('DELETE FROM rag.rag_messages WHERE file_key = $1', [key]);
                return result.rowCount;
            });
        },
    };

    async function readCandidates(statement, matches, limits, signal, onRow) {
        signal.throwIfAborted();
        if (!matches.length) return [];
        const values = [matches.map(match => match.fileKey), matches.map(match => match.source.id), ...limits];
        if (!onRow) {
            const result = await pool.query(statement, values);
            signal.throwIfAborted();
            return result.rows;
        }

        const client = await pool.connect();
        let discard = false;
        try {
            signal.throwIfAborted();
            await new Promise((resolve, reject) => {
                const query = new Query({ text: statement, values });
                let rowError;
                query.on('row', row => {
                    if (signal.aborted || rowError) return;
                    try {
                        onRow(row);
                    } catch (error) {
                        rowError = error;
                    }
                });
                query.once('end', () => rowError ? reject(rowError) : resolve());
                query.once('error', reject);
                client.query(query);
            });
        } catch (error) {
            discard = true;
            throw error;
        } finally {
            client.release(discard);
        }
        signal.throwIfAborted();
    }

    async function withFile(key, work) {
        return transaction(async client => {
            // Cleanup and replacement for the same export share this lock.
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
            return work(client);
        });
    }
}

function openMessagePool() {
    const { MSG_DB_HOST, MSG_DB_NAME, MSG_DB_USER, MSG_DB_PASSWORD } = process.env;
    if (!MSG_DB_HOST || !MSG_DB_NAME || !MSG_DB_USER || !MSG_DB_PASSWORD) {
        throw new Error('Не настроено подключение к PostgreSQL для сообщений');
    }
    return new Pool({
        host: MSG_DB_HOST, database: MSG_DB_NAME, user: MSG_DB_USER, password: MSG_DB_PASSWORD,
        max: 2, connectionTimeoutMillis: 5000,
    });
}

module.exports = { createMessageStore, openMessagePool };
