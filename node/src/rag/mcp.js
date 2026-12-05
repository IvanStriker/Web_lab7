const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');
const backend = require('../common/backend');
const { HttpError, readJson } = require('../common/http');
const { search, readContext } = require('./search');

async function handleMcp(req, res) {
    await backend.authenticate(req);
    const input = req.method === 'POST' ? await readJson(req) : undefined;
    const disconnected = new AbortController();
    const server = new McpServer({ name: 'telegram-rag', version: '1.0.0' });
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });

    function register(name, description, inputSchema, read) {
        server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: true } },
            async (args, { signal }) => {
                try {
                    const result = await read(args, AbortSignal.any([signal, disconnected.signal]));
                    return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
                } catch (error) {
                    if (!(error instanceof HttpError) && !disconnected.signal.aborted) {
                        console.error(error.name, name, 'MCP tool failed');
                    }
                    return {
                        isError: true,
                        content: [{ type: 'text', text: error instanceof HttpError ? error.message : 'Инструмент недоступен' }],
                    };
                }
            });
    }

    register('rag_search', 'Найти объявления и сообщения в Telegram-выгрузках.', {
        query: z.string().trim().min(1).max(1500),
        k: z.union([z.literal(3), z.literal(5), z.literal(10)]).optional(),
    }, async ({ query, k }, signal) => ({ matches: await search({ query, k: k ?? 5 }, signal) }));

    register('rag_message_context', 'Уточнить контекст сообщения по ID карточки: до трёх соседей с каждой стороны и цепочка ответов.', {
        result_id: z.string().min(1).max(256),
        message_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        direction: z.enum(['before', 'after', 'around']),
    }, async ({ result_id, message_id, direction }, signal) => ({
        matches: [await readContext(result_id, message_id, direction, signal)],
    }));

    res.once('close', () => {
        if (!res.writableEnded) disconnected.abort();
        void server.close().catch(error => console.error(error.name, 'MCP transport close failed'));
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, input);
}

module.exports = { handleMcp };
