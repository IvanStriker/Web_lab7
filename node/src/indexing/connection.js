const Redis = require('ioredis');
const { HttpError } = require('../common/http');

const queueName = 'telegram-indexing';
let connection;

function getConnection() {
    if (!connection) {
        if (!process.env.REDIS_URL) throw new HttpError(503, 'Очередь индексации не настроена');
        connection = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1 });
        connection.on('error', error => console.error('Ошибка Redis индексации:', error.message));
    }
    return connection;
}

function workerConnection() {
    return { url: process.env.REDIS_URL, maxRetriesPerRequest: null };
}

module.exports = { queueName, getConnection, workerConnection };
