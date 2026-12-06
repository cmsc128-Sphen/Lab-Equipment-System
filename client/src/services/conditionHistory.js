import { measuredQuantity } from './returnOperations.js'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function key(accountId, requestId) {
    if (!accountId || !uuid.test(requestId)) throw new Error('Sign in to correct chemical usage.')

    return `les-chemical-correction:${encodeURIComponent(accountId)}:${requestId}`
}

function validate(intent) {
    if (!uuid.test(intent?.requestId ?? '') || !uuid.test(intent.usageId ?? '') || !uuid.test(intent.payload?.operationId ?? '')
        || !Number.isFinite(Date.parse(intent.payload.expectedUpdatedAt)) || !intent.payload.reason?.trim()
        || ['used', 'discarded'].some((name) => !Number.isSafeInteger(intent.payload[name]) || intent.payload[name] < 0)) {
        throw new Error('Saved chemical correction is unreadable. Review the record before clearing recovery.')
    }
}

export function correctionIntent(requestId, usage, used, discarded, reason) {
    const intent = { requestId, usageId: usage.id, payload: { operationId: crypto.randomUUID(),
        expectedUpdatedAt: usage.updated_at, used: measuredQuantity(used, usage.unit),
        discarded: measuredQuantity(discarded, usage.unit), reason: reason.trim() } }

    validate(intent)

    if (intent.payload.used + intent.payload.discarded !== usage.qty_issued) throw new Error('Used plus discarded must equal the actual issued quantity.')

    return intent
}

export function readCorrection(accountId, requestId, storage = localStorage) {
    const value = storage.getItem(key(accountId, requestId))

    if (!value) return null

    const intent = JSON.parse(value)

    validate(intent)

    if (intent.requestId !== requestId) throw new Error('Saved correction belongs to a different booking.')

    return intent
}

export function saveCorrection(accountId, intent, storage = localStorage) {
    validate(intent)

    const storageKey = key(accountId, intent.requestId)

    const serialized = JSON.stringify(intent)

    const existing = storage.getItem(storageKey)

    if (existing && existing !== serialized) throw new Error('Check the original unresolved correction first.')

    storage.setItem(storageKey, serialized)

    if (storage.getItem(storageKey) !== serialized) throw new Error('Allow browser storage before correcting usage.')
}

export function clearCorrection(accountId, requestId, storage = localStorage) {
    storage.removeItem(key(accountId, requestId))
}

export function createConditionHistoryClient({ getAccessToken, fetchImpl = fetch }) {
    async function request(path, options = {}) {
        const token = await getAccessToken()

        if (!token) throw new Error('Sign in again to view condition history.')

        const response = await fetchImpl(`/api/admin${path}`, { ...options,
            headers: { Authorization: `Bearer ${token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) }, cache: 'no-store',
            signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
        })

        const body = await response.json().catch(() => null)

        if (!response.ok || !body) throw Object.assign(new Error(body?.error?.message ?? 'Unable to confirm the result. Retry the same operation.'), {
            definitive: [400, 404, 409].includes(response.status) && ['LIFECYCLE_INVALID', 'LIFECYCLE_STALE', 'LIFECYCLE_QUANTITY', 'LIFECYCLE_NOT_FOUND'].includes(body?.error?.code),
        })

        return body
    }

    return {
        async read(requestId, at, signal) {
            const body = await request(`/records/${requestId}/conditions${at ? `?at=${encodeURIComponent(at)}` : ''}`, { signal })

            if (body.requestId !== requestId || (body.at ?? null) !== (at ?? null)
                || ['damage', 'resolutions', 'usages', 'revisions', 'actors'].some((name) => !Array.isArray(body[name]))) {
                throw new Error('Condition history is incomplete. Retry the read.')
            }

            return body
        },
        async correct(intent) {
            validate(intent)

            const body = await request(`/bookings/${intent.requestId}/chemical-usage/${intent.usageId}/corrections`, { method: 'POST', body: JSON.stringify(intent.payload) })

            if (body.ok !== true || body.result?.requestId !== intent.requestId || body.result?.usageId !== intent.usageId
                || body.result.operationId !== intent.payload.operationId || typeof body.result.replayed !== 'boolean'
                || !Number.isFinite(Date.parse(body.result.updatedAt))) throw new Error('The correction receipt could not be confirmed. Check the same operation.')

            return body.result
        },
    }
}
