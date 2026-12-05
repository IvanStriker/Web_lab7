const { embeddingText, messageText } = require('./chunks');

const shortAnswers = new Set(['да', 'нет', 'есть', 'неа', 'ага']);
const genericListings = new Set(['продам', 'куплю', 'отдам', 'обменяю']);
const emptyField = /^\s*(контакт|id|тип сделки|стоимость|цена)\s*[:：]\s*$/iu;
const idField = /^\s*id\s*[:：]\s*(\d+)\s*$/iu;

function readableText(message) {
    return messageText(message.text).replace(/\0/g, '').split(/\r?\n/u)
        .filter(line => !emptyField.test(line) && idField.exec(line)?.[1] !== String(message.id))
        .join('\n').trim();
}

function messageRows(messages) {
    const rows = new Map();
    for (const message of messages) {
        if (message?.type !== 'message' || !Number.isSafeInteger(message.id) || rows.has(message.id)) continue;
        const replyTo = Number.isSafeInteger(message.reply_to_message_id) && message.reply_to_message_id !== message.id
            ? message.reply_to_message_id : null;
        const text = readableText(message);
        const phrase = text.normalize('NFKC').toLowerCase()
            .replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '').replace(/\s+/gu, ' ');
        const useful = !genericListings.has(phrase) && (shortAnswers.has(phrase) || embeddingText(text));
        const author = message.from ?? message.actor ?? message.from_id;
        rows.set(message.id, {
            message_id: message.id,
            reply_to_message_id: replyTo,
            author: useful && typeof author === 'string' ? author.replace(/\0/g, '') : null,
            sent_at: typeof message.date === 'string' ? message.date.replace(/\0/g, '') : null,
            message_text: useful ? text : null,
        });
    }

    const retained = new Map();
    for (const row of rows.values()) {
        if (row.message_text === null) continue;
        for (let ancestor = row; ancestor && !retained.has(ancestor.message_id);
            ancestor = rows.get(ancestor.reply_to_message_id)) {
            retained.set(ancestor.message_id, ancestor);
        }
    }
    return [...retained.values()];
}

module.exports = { messageRows };
