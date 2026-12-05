const assert = require('node:assert/strict');
const { createServer, request } = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const backend = require('./backend');
const { handleImport, handleExport } = require('../endpoints');

test('CSV import sends one create batch and rejects duplicates before calling Java', async t => {
    const calls = [];
    t.mock.method(backend, 'authenticate', async req => ({
        owner: 1, admin: req.headers['x-test-role'] !== 'USER', authorization: 'Bearer test',
    }));
    t.mock.method(backend, 'java', async (path, authorization, options) => {
        calls.push({ path, authorization, options });
        return Response.json({ saved: JSON.parse(options.body).length });
    });
    const server = createServer((req, res) => {
        handleImport(req, res).catch(error => {
            res.writeHead(error.status ?? 500).end();
        });
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const endpoint = 'http://127.0.0.1:' + server.address().port + '/transfers/journal/csv_file';
    const header = '\ufeffid,name,group,dormitory,room,moveinDate,country,notes,revision\r\n';
    const first = '1,Анна,P3223,,,,,"Строка ""1""\nСтрока 2",deadbeef-0000-4000-8000-0123456789ab\r\n';
    async function upload(rows, allowEditing = false) {
        const response = await fetch(endpoint + '?allowEditing=' + allowEditing, { method: 'POST', body: header + rows });
        return response;
    }
    try {
        const forbidden = await fetch(endpoint, { method: 'POST', headers: { 'X-Test-Role': 'USER' }, body: header + first });
        assert.equal(forbidden.status, 403);
        const invalid = await fetch(endpoint, {
            method: 'POST',
            body: Buffer.concat([Buffer.from(header + '1,Анна,P3223,,,,,abc'), Buffer.from([0xff]), Buffer.from(',\r\n')]),
        });
        assert.equal(invalid.status, 422);
        const truncated = await fetch(endpoint, {
            method: 'POST',
            body: Buffer.concat([Buffer.from(header + '1,Анна,P3223,,,,,abc'), Buffer.from([0xd0])]),
        });
        assert.equal(truncated.status, 422);
        const duplicate = await upload(first + first);
        assert.equal(duplicate.status, 409);
        assert.equal(calls.length, 0);

        const completed = await upload(first + '2,Иван,P3223,,,,,,\r\n');
        assert.equal(completed.status, 200);
        assert.deepEqual(await completed.json(), { saved: 2, unchanged: 0 });
        assert.equal(calls.length, 1);
        assert.equal(calls[0].path, '/journal-support/csv?allowEditing=false');
        assert.equal(calls[0].options.headers['X-Journal-Secret'], backend.relaySecret);
        const students = JSON.parse(calls[0].options.body);
        assert.equal(students[0].student.notes, 'Строка "1"\nСтрока 2');
        assert.deepEqual(students.map(row => row.student.id), [1, 2]);
        assert.equal(students[0].revision, null);

        const edited = await upload(first, true);
        assert.equal(edited.status, 200);
        assert.equal(calls[1].path, '/journal-support/csv?allowEditing=true');
        assert.equal(JSON.parse(calls[1].options.body)[0].revision, 'deadbeef-0000-4000-8000-0123456789ab');

        const encoded = Buffer.from(header + first);
        const boundary = encoded.indexOf(Buffer.from('Анна')) + 1;
        const split = request(endpoint, { method: 'POST' });
        const response = once(split, 'response');
        split.write(encoded.subarray(0, boundary));
        split.end(encoded.subarray(boundary));
        const [completedSplit] = await response;
        assert.equal(completedSplit.statusCode, 200);
        completedSplit.resume();
        assert.equal(JSON.parse(calls[2].options.body)[0].student.name, 'Анна');

    } finally {
        server.close();
    }
});

test('CSV export sends the first record before the snapshot finishes', async t => {
    let releasePage;
    const secondPage = new Promise(resolve => { releasePage = resolve; });
    const pages = [];
    t.mock.method(backend, 'authenticate', async () => ({ owner: 1, authorization: 'Bearer test' }));
    t.mock.method(backend, 'java', async path => {
        pages.push(path);
        return new Response(new ReadableStream({
            async start(controller) {
                const encoder = new TextEncoder();
                controller.enqueue(encoder.encode('2\n{"id":1,"name":"Студент 1"}\n'));
                await secondPage;
                controller.enqueue(encoder.encode('{"id":2,"name":"Студент 2"}\n'));
                controller.close();
            },
        }));
    });
    const server = createServer((req, res) => {
        handleExport(req, res).catch(error => {
            if (!res.headersSent) res.writeHead(error.status ?? 500).end();
        });
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const endpoint = 'http://127.0.0.1:' + server.address().port + '/transfers/journal/csv_file';
    try {
        const response = await fetch(endpoint, { signal: AbortSignal.timeout(3000) });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('x-csv-total-rows'), '2');
        assert.equal(response.headers.get('content-disposition'), 'attachment; filename="students.csv"');
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let first = '';
        while (!first.includes('1,Студент 1')) {
            const chunk = await reader.read();
            assert.ok(!chunk.done);
            first += decoder.decode(chunk.value, { stream: true });
        }
        assert.match(first, /id,name.*\n1,Студент 1/);
        const duplicate = await fetch(endpoint);
        assert.equal(duplicate.status, 429);
        releasePage();
        let remaining = '';
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
            remaining += Buffer.from(chunk.value).toString();
        }
        assert.match(remaining, /2,Студент 2/);
        assert.deepEqual(pages, ['/journal-support/csv']);
    } finally {
        releasePage();
        server.close();
    }
});
