const localHosts = new Set(['localhost', '127.0.0.1', '[::1]'])

function apiOrigin(value, requestUrl) {
    const origin = new URL(value)

    const localPreview = localHosts.has(requestUrl.hostname) && localHosts.has(origin.hostname)

    if ((origin.protocol !== 'https:' && !(localPreview && origin.protocol === 'http:'))
        || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash
        || origin.origin === requestUrl.origin) {
        throw new Error('Invalid backend origin')
    }

    return origin
}

function unavailable(code) {
    return Response.json({ error: {
        code,
        message: 'The backend is unavailable. A change may already be saved; check its status before submitting again.',
    } }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
}

export async function serveRequest(request, env, fetchImpl = fetch) {
    const source = new URL(request.url)

    if (source.pathname !== '/api' && !source.pathname.startsWith('/api/')) {
        return env.ASSETS.fetch(request)
    }

    let target

    try {
        target = apiOrigin(env.API_ORIGIN, source)
    } catch {
        // ERROR for missing/invalid deployment configuration; never print environment values.
        console.error('[ERROR] hosting.api_not_configured nextAction=set_API_ORIGIN')

        return unavailable('API_NOT_CONFIGURED')
    }

    target.pathname = source.pathname

    target.search = source.search

    const headers = new Headers(request.headers)

    headers.delete('host')

    headers.delete('cookie')

    try {
        // INFO before one upstream attempt; no user headers, URL queries or request bodies are logged.
        console.log(`[INFO] hosting.api_started method=${request.method}`)

        const upstream = await fetchImpl(target.href, {
            method: request.method,
            headers,
            body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
            duplex: 'half',
            redirect: 'manual',
            signal: AbortSignal.timeout(30000),
            cache: 'no-store',
        })

        // Do not follow an infrastructure redirect carrying the user's bearer token to another origin.
        if (upstream.status >= 300 && upstream.status < 400
            || upstream.headers.get('content-type')?.includes('text/html')) {
            await upstream.body?.cancel()

            // WARN for an upstream routing/cold-start page; return JSON so existing recovery logic can retain the intent.
            console.warn('[WARN] hosting.api_unavailable nextAction=check_same_operation')

            return unavailable('API_UNAVAILABLE')
        }

        const responseHeaders = new Headers(upstream.headers)

        responseHeaders.set('Cache-Control', 'no-store')

        responseHeaders.delete('set-cookie')

        // INFO after the upstream responds; authorization failures retain their original status and JSON.
        console.log(`[INFO] hosting.api_completed status=${upstream.status}`)

        return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders })
    } catch {
        // ERROR when the response is unknown; POST/PUT commands are never automatically retried by the proxy.
        console.error('[ERROR] hosting.api_failed nextAction=check_same_operation')

        return unavailable('API_UNAVAILABLE')
    }
}

export default { fetch: (request, env) => serveRequest(request, env) }
