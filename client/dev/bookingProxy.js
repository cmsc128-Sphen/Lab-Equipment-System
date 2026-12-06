const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function configureBookingProxy(proxy, logger = console) {
    proxy.on('error', (error, request) => {
        if (request.method !== 'POST' || request.url?.split('?')[0] !== '/api/bookings') return

        const suppliedId = request.headers['x-request-id']

        const requestId = typeof suppliedId === 'string' && uuidPattern.test(suppliedId) ? suppliedId : 'untracked'

        const code = ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE'].includes(error.code) ? error.code : 'PROXY_ERROR'

        // WARN for a failed proxy exchange; never log headers, payloads, raw errors or query strings.
        logger.warn(`[WARN] bookings.proxy_failed requestId=${requestId} code=${code} at=${new Date().toISOString()} nextAction=check_same_submission`)
    })
}
