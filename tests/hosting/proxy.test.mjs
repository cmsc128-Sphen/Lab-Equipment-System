import test from 'node:test'

import assert from 'node:assert/strict'

import { serveRequest } from '../../client/worker/index.js'

import { checkDeploymentEnvironment } from '../../client/scripts/check-deploy-env.js'

test('hosted API proxy preserves method, payload, bearer identity and query while dropping cookies', async () => {
    const payload = JSON.stringify({ operationId: 'original-operation', items: [{ quantity: 100 }] })

    const request = new Request('https://les.example.com/api/bookings?state=pending', {
        method: 'POST', body: payload,
        headers: { Authorization: 'Bearer user-session', Cookie: 'unrelated=private', 'Content-Type': 'application/json', 'X-Request-ID': 'request-id' },
    })

    let calls = 0

    const response = await serveRequest(request, { API_ORIGIN: 'https://les-api.up.railway.app' }, async (url, options) => {
        calls += 1

        assert.equal(url, 'https://les-api.up.railway.app/api/bookings?state=pending')

        assert.equal(options.method, 'POST')

        assert.equal(options.headers.get('authorization'), 'Bearer user-session')

        assert.equal(options.headers.get('cookie'), null)

        assert.equal(options.headers.get('x-request-id'), 'request-id')

        assert.equal(await new Response(options.body).text(), payload)

        assert.equal(options.redirect, 'manual')

        return Response.json({ saved: true }, { status: 201, headers: { 'Set-Cookie': 'do-not-forward=1' } })
    })

    assert.equal(calls, 1)

    assert.equal(response.status, 201)

    assert.equal(response.headers.get('cache-control'), 'no-store')

    assert.equal(response.headers.get('set-cookie'), null)

    assert.deepEqual(await response.json(), { saved: true })
})

test('network loss and upstream HTML/redirects return JSON without replaying a booking mutation', async () => {
    for (const reply of [() => { throw new Error('Sensitive upstream details') },
        () => Response.redirect('https://another.example.com', 302),
        () => new Response('<html>Cold start</html>', { status: 502, headers: { 'Content-Type': 'text/html' } })]) {
        let calls = 0

        const response = await serveRequest(new Request('https://les.example.com/api/bookings', { method: 'POST', body: '{}' }),
            { API_ORIGIN: 'https://backend.example.com' }, async () => { calls += 1; return reply() })

        assert.equal(calls, 1)

        assert.equal(response.status, 503)

        assert.equal((await response.json()).error.code, 'API_UNAVAILABLE')
    }
})

test('invalid origins fail closed, local previews are supported and authorization failures retain their status', async () => {
    for (const origin of [undefined, 'http://backend.example.com', 'https://user:secret@backend.example.com',
        'https://backend.example.com/path', 'https://les.example.com', 'https://backend.example.com/?secret=x']) {
        const response = await serveRequest(new Request('https://les.example.com/api/health'), { API_ORIGIN: origin },
            async () => { throw new Error('Must not forward invalid configuration') })

        assert.equal((await response.json()).error.code, 'API_NOT_CONFIGURED')
    }

    const response = await serveRequest(new Request('http://127.0.0.1:8787/api/auth/me'), { API_ORIGIN: 'http://127.0.0.1:3000' },
        async () => Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 }))

    assert.equal(response.status, 401)

    assert.equal((await response.json()).error.code, 'UNAUTHENTICATED')
})

test('React navigation paths reach the asset binding rather than the backend', async () => {
    for (const path of ['/reset-password', '/student/requests/123', '/staff/returns', '/apiary']) {
        const request = new Request('https://les.example.com' + path)

        const response = await serveRequest(request, { ASSETS: { async fetch(received) {
            assert.equal(received, request)

            return new Response('<html>React application</html>')
        } } }, async () => { throw new Error('Navigation must not call the backend') })

        assert.equal(response.status, 200)
    }
})

test('deployment preflight requires public Supabase settings and rejects server secrets', () => {
    const settings = { VITE_SUPABASE_URL: 'https://project.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test-key' }

    assert.doesNotThrow(() => checkDeploymentEnvironment(settings))

    for (const key of ['sb_secret_private', `header.${Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')}.signature`]) {
        assert.throws(() => checkDeploymentEnvironment({ ...settings, VITE_SUPABASE_PUBLISHABLE_KEY: key }))
    }

    assert.throws(() => checkDeploymentEnvironment({}), /Set VITE_SUPABASE/)

    assert.throws(() => checkDeploymentEnvironment({ ...settings, VITE_SUPABASE_URL: 'http://localhost:54321' }), /HTTPS/)
})
