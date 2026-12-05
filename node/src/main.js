const http = require('node:http');
const createRouter = require('find-my-way');
const { HttpError, json } = require('./common/http');
const endpoints = require('./endpoints');
const { handleMcp } = require('./rag/mcp');
const indexing = require('./indexing/queue');
const { broadcast } = require('./common/webrtc');

const router = createRouter({ defaultRoute: endpoints.handleNotFound });

router.post('/private/student-changes', endpoints.handleStudentChanges);
router.post('/live/connections', endpoints.handleLiveConnection);
router.get('/live/ice', endpoints.handleIceServers);
router.post('/transfers/journal/csv_file', endpoints.handleImport);
router.get('/transfers/journal/csv_file', endpoints.handleExport);
router.post('/transfers/tg/json_file', endpoints.handleTelegramImport);
router.get('/transfers/tg/json_file', endpoints.handleTelegramExport);
router.delete('/transfers/tg/json_file', endpoints.handleTelegramDelete);
router.get('/transfers/tg/json_files', endpoints.handleTelegramList);
router.post('/rag/search', endpoints.handleRagSearch);
router.on(['GET', 'POST', 'DELETE'], '/mcp', handleMcp);
router.get('/rag/search/message', endpoints.handleRagMessage);

indexing.start(status => broadcast({ type: 'tg-indexing', ...status }));

async function route(req, res) {
    return router.lookup(req, res);
}

http.createServer((req, res) => {
    route(req, res).catch(error => {
        if (res.destroyed) return;
        if (res.headersSent) return res.destroy();
        if (!(error instanceof HttpError)) {
            console.error(error.name, 'request failed');
            return json(res, { message: 'Не удалось обработать запрос' }, 502);
        }
        const message = error.record ? 'Запись ' + error.record + ': ' + error.message : error.message;
        json(res, { message }, error.status);
    });
}).listen(8000, '0.0.0.0');
