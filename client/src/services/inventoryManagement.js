const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function validate(intent) {
    if (!['active', 'rationing', 'damage'].includes(intent?.kind) || !uuid.test(intent.itemId ?? '')
        || !uuid.test(intent.payload?.operationId ?? '') || !Number.isFinite(Date.parse(intent.payload.expectedUpdatedAt))
        || (intent.kind === 'damage' && !uuid.test(intent.incidentId ?? ''))) {
        throw new Error('Saved inventory operation is unreadable. Check the saved outcome before discarding it.')
    }
}

function storageKey(accountId, itemId) {
    if (!accountId || !uuid.test(itemId)) throw new Error('Sign in to manage this item.')

    return `les-inventory-management:${encodeURIComponent(accountId)}:${itemId}`
}

export function readInventoryOperation(accountId, itemId, storage = localStorage) {
    const value = storage.getItem(storageKey(accountId, itemId))

    if (!value) return null

    const intent = JSON.parse(value)

    validate(intent)

    if (intent.itemId !== itemId) throw new Error('Saved operation belongs to a different item.')

    return intent
}

export function saveInventoryOperation(accountId, intent, storage = localStorage) {
    validate(intent)

    const key = storageKey(accountId, intent.itemId)

    const value = JSON.stringify(intent)

    const existing = storage.getItem(key)

    if (existing && existing !== value) throw new Error('Check the unresolved operation for this item first.')

    storage.setItem(key, value)

    if (storage.getItem(key) !== value) throw new Error('Allow browser storage before saving inventory changes.')
}

export function clearInventoryOperation(accountId, itemId, storage = localStorage) {
    storage.removeItem(storageKey(accountId, itemId))
}

export function createInventoryManagementClient({ getAccessToken, fetchImpl = fetch }) {
    async function request(path, { signal, method = 'GET', payload } = {}) {
        const token = await getAccessToken()

        if (!token) throw new Error('Sign in again to manage inventory.')

        const response = await fetchImpl(`/api/admin/inventory/${path}`, {
            method, headers: { Authorization: `Bearer ${token}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
            body: payload ? JSON.stringify(payload) : undefined, cache: 'no-store',
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
        })

        const body = await response.json().catch(() => null)

        if (!response.ok || !body) {
            const definitive = [400, 404, 409].includes(response.status)
                && ['LIFECYCLE_INVALID', 'LIFECYCLE_NOT_FOUND', 'LIFECYCLE_STALE', 'LIFECYCLE_QUANTITY', 'LIFECYCLE_KEY_REUSED'].includes(body?.error?.code)

            throw Object.assign(new Error(body?.error?.message ?? 'Unable to confirm the result. Check the same saved operation.'), { definitive })
        }

        return body
    }

    return {
        async damage(itemId, page = 1, signal) {
            const result = await request(`${itemId}/damage?page=${page}&limit=20`, { signal })

            if (!Array.isArray(result.incidents) || result.page !== page || !Number.isSafeInteger(result.total)
                || result.incidents.some((row) => row.item_id !== itemId || !uuid.test(row.id)
                    || !Number.isSafeInteger(row.qty_unresolved) || !Number.isFinite(Date.parse(row.updated_at)))) {
                throw new Error('The incident list is incomplete. Refresh before resolving damage.')
            }

            return result
        },
        async audit(itemId, page = 1, signal) {
            const result = await request(`${itemId}/audit?page=${page}&limit=20`, { signal })

            if (!Array.isArray(result.entries) || result.page !== page || !Number.isSafeInteger(result.total)
                || result.entries.some((entry) => entry.item_id !== itemId || !uuid.test(entry.id)
                    || !Number.isFinite(Date.parse(entry.created_at)))) throw new Error('Inventory history is incomplete. Retry the read.')

            return result
        },
        async send(intent) {
            validate(intent)

            const suffix = intent.kind === 'damage' ? `damage/${intent.incidentId}/resolve` : intent.kind

            const body = await request(`${intent.itemId}/${suffix}`, {
                method: intent.kind === 'damage' ? 'POST' : 'PATCH', payload: intent.payload,
            })

            const result = body.result

            if (body.ok !== true || result?.operationId !== intent.payload.operationId || result.itemId !== intent.itemId
                || typeof result.replayed !== 'boolean' || !Number.isFinite(Date.parse(result.updatedAt))
                || (intent.kind === 'damage' && (result.incidentId !== intent.incidentId || result.quantity !== intent.payload.quantity || result.action !== intent.payload.action))
                || (intent.kind === 'active' && result.isActive !== intent.payload.isActive)
                || (intent.kind === 'rationing' && (result.policy?.isRationed !== intent.payload.isRationed || result.policy?.rationLimit !== intent.payload.rationLimit))) {
                throw new Error('The save response could not be confirmed. Check this same operation.')
            }

            return result
        },
    }
}
