import http from 'node:http'

import assert from 'node:assert/strict'

import { spawn, execFileSync } from 'node:child_process'

import { fileURLToPath } from 'node:url'

import { setTimeout as delay } from 'node:timers/promises'

const clientDirectory = fileURLToPath(new URL('../client/', import.meta.url))

const wrangler = fileURLToPath(new URL('../client/node_modules/wrangler/bin/wrangler.js', import.meta.url))

const backend = http.createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json')

    if (request.url === '/api/health') {
        response.end(JSON.stringify({ status: 'ok', service: 'hosting-fixture' }))
    } else if (request.url === '/api/auth/me') {
        response.writeHead(401).end(JSON.stringify({ error: { code: 'UNAUTHENTICATED' } }))
    } else if (request.url === '/api/bookings' && request.method === 'POST') {
        let body = ''

        for await (const chunk of request) body += chunk

        response.writeHead(201).end(JSON.stringify({ received: JSON.parse(body), authorized: request.headers.authorization === 'Bearer fixture-session' }))
    } else {
        response.writeHead(404).end(JSON.stringify({ error: { code: 'NOT_FOUND' } }))
    }
})

let worker

try {
    // INFO before starting isolated local services; the fixture never calls Supabase, Google or Railway.
    console.log('[INFO] hosting_check.starting external_services=false')

    await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve))

    const portProbe = http.createServer()

    await new Promise((resolve) => portProbe.listen(0, '127.0.0.1', resolve))

    const port = portProbe.address().port

    await new Promise((resolve) => portProbe.close(resolve))

    worker = spawn(process.execPath, [wrangler, 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0',
        '--var', `API_ORIGIN:http://127.0.0.1:${backend.address().port}`], {
        cwd: clientDirectory, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false' },
    })

    // Drain output without echoing local bindings or account metadata into test logs.
    worker.stdout.resume()

    worker.stderr.resume()

    let spawnError

    worker.on('error', (error) => { spawnError = error })

    const origin = `http://127.0.0.1:${port}`

    const deadline = Date.now() + 45000

    let ready = false

    while (Date.now() < deadline) {
        if (spawnError || worker.exitCode !== null) throw new Error('The local Cloudflare runtime did not start.')

        try {
            const response = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(1000) })

            ready = response.ok && (await response.json()).service === 'hosting-fixture'
        } catch { /* Retry only the read-only readiness probe while the emulator starts. */ }

        if (ready) break

        await delay(250)
    }

    assert.equal(ready, true, 'Local Cloudflare API forwarding must become ready')

    for (const path of ['/login', '/reset-password', '/student/requests/example', '/staff/returns']) {
        const response = await fetch(origin + path, { headers: { Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' } })

        assert.equal(response.status, 200, path)

        assert.match(await response.text(), /<div id="root"><\/div>/, path)
    }

    const unauthorized = await fetch(origin + '/api/auth/me')

    assert.equal(unauthorized.status, 401)

    assert.equal((await unauthorized.json()).error.code, 'UNAUTHENTICATED')

    const payload = { operationId: 'same-operation', expectedUpdatedAt: '2026-12-06T00:00:00.123456Z', items: [{ quantity: 100 }] }

    const saved = await fetch(origin + '/api/bookings', { method: 'POST',
        headers: { Authorization: 'Bearer fixture-session', 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })

    assert.equal(saved.status, 201)

    assert.equal(saved.headers.get('cache-control'), 'no-store')

    assert.deepEqual(await saved.json(), { received: payload, authorized: true })

    const unknown = await fetch(origin + '/api/not-implemented', { headers: { Accept: 'text/html' } })

    assert.equal(unknown.status, 404)

    assert.equal((await unknown.json()).error.code, 'NOT_FOUND')

    // INFO only after real workerd routing, deep links, auth failures and unchanged POST payloads pass.
    console.log('[INFO] hosting_check.completed runtime=workerd cases=deep_links,api,auth,post,unknown_route')
} catch (error) {
    // ERROR exposes only our controlled assertion/startup context, never child-process bindings or credentials.
    console.error(`[ERROR] hosting_check.failed message=${error.message} nextAction=check_hosting_configuration`)

    process.exitCode = 1
} finally {
    if (worker && worker.exitCode === null && worker.pid) {
        if (process.platform === 'win32') {
            try { execFileSync('taskkill', ['/pid', String(worker.pid), '/t', '/f'], { stdio: 'ignore' }) } catch { /* Already exited. */ }
        } else {
            worker.kill('SIGTERM')

            await Promise.race([new Promise((resolve) => worker.once('exit', resolve)), delay(5000)])

            if (worker.exitCode === null) worker.kill('SIGKILL')
        }
    }

    backend.closeAllConnections()

    await new Promise((resolve) => backend.close(resolve))

    // INFO after only this script's temporary listeners/processes have been stopped.
    console.log('[INFO] hosting_check.cleaned_up')
}
