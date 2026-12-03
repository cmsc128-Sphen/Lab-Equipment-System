const test = require('node:test');

const assert = require('node:assert/strict');

const http = require('node:http');

const { pathToFileURL } = require('node:url');

const path = require('node:path');

const express = require('express');

const { traceBookingSubmission } = require('../bookings/diagnostics');

const traceId = '2dd0e10f-aa15-4d25-9414-6658fb2bdc32';

async function listen(server, port = 0) {
    await new Promise((resolve, reject) => {
        server.once('error', reject);

        server.listen(port, '127.0.0.1', () => {
            server.removeListener('error', reject);

            resolve();
        });
    });

    return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
    server.closeAllConnections();

    await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
    });
}

test('submission diagnostics correlate rejected HTTP requests without logging personal data or credentials', async (context) => {
    const logs = [];

    context.mock.method(console, 'log', (message) => logs.push(message));

    const app = express();

    app.use(traceBookingSubmission);

    app.use(express.json());

    app.post('/api/bookings', (_request, response) => response.sendStatus(401));

    const server = http.createServer(app);

    const baseUrl = await listen(server);

    try {
        for (const suppliedId of [traceId, 'SECRET-INVALID-HEADER']) {
            // Rejected requests still need a trace; arbitrary header text must not enter logs.
            const response = await fetch(`${baseUrl}/api/bookings`, {
                method: 'POST',
                headers: { 'X-Request-ID': suppliedId, Authorization: 'Bearer SECRET-TOKEN', 'Content-Type': 'application/json' },
                body: JSON.stringify({ subject: 'SECRET-SUBJECT' }),
            });

            const returnedId = response.headers.get('X-Request-ID');

            assert.equal(response.status, 401);

            assert.match(returnedId, /^[0-9a-f-]{36}$/i);

            if (suppliedId === traceId) assert.equal(returnedId, traceId);

            assert.ok(logs.some((line) => line.includes(`http_finished requestId=${returnedId}`) && line.includes('status=401')));
        }

        assert.doesNotMatch(logs.join('\n'), /SECRET/);
    } finally {
        await close(server);
    }
});

test('a socket closed before HTTP completion is recorded as interrupted rather than successful', async (context) => {
    const logs = [];

    context.mock.method(console, 'log', (message) => logs.push(message));

    context.mock.method(console, 'warn', (message) => logs.push(message));

    const app = express();

    app.use(traceBookingSubmission);

    // Deliberately drop the connection without claiming whether a mutation committed.
    app.post('/api/bookings', (request) => request.socket.destroy());

    const server = http.createServer(app);

    const baseUrl = await listen(server);

    try {
        await assert.rejects(fetch(`${baseUrl}/api/bookings`, {
            method: 'POST', headers: { 'X-Request-ID': traceId }, signal: AbortSignal.timeout(3000),
        }));

        assert.ok(logs.some((line) => line.includes(`http_interrupted requestId=${traceId}`)));

        assert.ok(!logs.some((line) => line.includes('http_finished')));
    } finally {
        await close(server);
    }
});

test('real Vite proxy resets and backend downtime preserve the original booking payload on deliberate retry', async () => {
    const clientRoot = path.resolve(__dirname, '../../client');

    const { createServer } = await import(pathToFileURL(path.join(clientRoot, 'node_modules/vite/dist/node/index.js')));

    const { configureBookingProxy } = await import(pathToFileURL(path.join(clientRoot, 'dev/bookingProxy.js')));

    const { createRequestSubmitter } = await import(pathToFileURL(path.join(clientRoot, 'src/services/bookingRequests.js')));

    const logs = [];

    const attempts = [];

    const saved = new Map();

    const upstream = http.createServer(async (request, response) => {
        const chunks = [];

        for await (const chunk of request) chunks.push(chunk);

        const payload = JSON.parse(Buffer.concat(chunks).toString());

        attempts.push({ payload, requestId: request.headers['x-request-id'] });

        // Stand in for a committed idempotent RPC, then lose its first response.
        if (!saved.has(payload.submissionKey)) saved.set(payload.submissionKey, { reference: 'REQ-PROXY', status: 'Approved' });

        if (attempts.length === 1) {
            request.socket.destroy();

            return;
        }

        response.setHeader('Content-Type', 'application/json');

        response.end(JSON.stringify(saved.get(payload.submissionKey)));
    });

    let upstreamListening = false;

    let proxy;

    try {
        const target = await listen(upstream);

        upstreamListening = true;

        const upstreamPort = upstream.address().port;

        proxy = await createServer({
            configFile: false,
            envDir: false,
            root: clientRoot,
            logLevel: 'silent',
            optimizeDeps: { noDiscovery: true, include: [] },
            server: {
                host: '127.0.0.1', port: 0,
                proxy: { '/api': { target, configure: (connection) => configureBookingProxy(connection, { warn: (line) => logs.push(line) }) } },
            },
        });

        await proxy.listen();

        const submit = createRequestSubmitter({
            endpoint: `http://127.0.0.1:${proxy.httpServer.address().port}/api/bookings`,
            getAccessToken: async () => 'LOCAL-TEST-TOKEN', timeoutMs: 5000,
        });

        const payload = { submissionKey: traceId, subject: 'LOCAL-TEST-SUBJECT' };

        // A real socket reset reaches the actual Vite proxy and the actual client adapter.
        await assert.rejects(submit(payload), (error) => ['NETWORK', 'SERVICE_UNAVAILABLE', 'REQUEST_FAILED'].includes(error.code));

        await close(upstream);

        upstreamListening = false;

        await assert.rejects(submit(payload), (error) => ['NETWORK', 'SERVICE_UNAVAILABLE', 'REQUEST_FAILED'].includes(error.code));

        await listen(upstream, upstreamPort);

        upstreamListening = true;

        assert.deepEqual(await submit(payload), { reference: 'REQ-PROXY', status: 'Approved' });

        assert.equal(saved.size, 1);

        assert.deepEqual(attempts.map((entry) => entry.payload), [payload, payload]);

        assert.notEqual(attempts[0].requestId, attempts[1].requestId);

        assert.ok(logs.some((line) => line.includes('code=ECONNRESET') && line.includes(`requestId=${attempts[0].requestId}`)));

        assert.ok(logs.some((line) => line.includes('code=ECONNREFUSED')));

        assert.doesNotMatch(logs.join('\n'), /LOCAL-TEST/);
    } finally {
        await proxy?.close();

        if (upstreamListening) await close(upstream);
    }
});
