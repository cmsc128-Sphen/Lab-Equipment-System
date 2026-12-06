import { measuredQuantity } from './returnOperations.js'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function sameBookingVersion(left, right) {
    const fraction = (value) => (String(value).match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0')

    return Number.isFinite(Date.parse(left)) && Date.parse(left) === Date.parse(right) && fraction(left) === fraction(right)
}

export async function readMissingEquipment(id, { getAccessToken, staff = true, page = 1, at = null, signal, fetchImpl = fetch }) {
    if (!uuid.test(id) || !Number.isInteger(page) || page < 1 || page > 10000) throw new Error('Use a valid booking and history page.')

    const token = await getAccessToken()

    if (!token) throw new Error('Sign in again to view missing-equipment history.')

    const query = new URLSearchParams({ page: String(page), limit: '20' })

    if (at) query.set('at', at)

    const response = await fetchImpl(`/api/${staff ? 'admin/' : ''}bookings/${id}/missing?${query}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) throw new Error(data?.error?.message || 'Unable to load missing-equipment history.')

    const quantity = (value) => Number.isSafeInteger(value) && value >= 0

    if (data?.requestId !== id || data.page !== page || data.limit !== 20 || data.at !== at
        || !Number.isFinite(Date.parse(data.updatedAt)) || !Number.isSafeInteger(data.total) || data.total < 0
        || !Array.isArray(data.balances) || data.balances.length > 100
        || data.balances.some((line) => !uuid.test(line.requestItemId) || !quantity(line.unresolved))
        || !Array.isArray(data.incidents) || data.incidents.length !== Math.min(20, Math.max(0, data.total - (page - 1) * 20))
        || data.incidents.some((line) => !uuid.test(line.id) || !uuid.test(line.requestItemId)
            || typeof line.name !== 'string' || typeof line.unit !== 'string' || typeof line.notes !== 'string' || typeof line.actor !== 'string'
            || !Number.isFinite(Date.parse(line.createdAt))
            || ['flagged', 'found', 'loss', 'unresolved'].some((key) => !quantity(line[key]) || (line.unit === 'pcs' && line[key] % 100 !== 0))
            || line.flagged !== line.found + line.loss + line.unresolved
            || !Number.isSafeInteger(line.resolutionCount) || line.resolutionCount < 0
            || !Array.isArray(line.resolutions) || line.resolutions.length !== Math.min(20, line.resolutionCount)
            || line.resolutions.some((entry) => !uuid.test(entry.id) || !['good', 'damaged', 'loss'].includes(entry.outcome)
                || !quantity(entry.quantity) || entry.quantity === 0 || (line.unit === 'pcs' && entry.quantity % 100 !== 0)
                || typeof entry.reason !== 'string' || typeof entry.actor !== 'string' || !Number.isFinite(Date.parse(entry.createdAt))))) {
        throw new Error('Missing-equipment history is incomplete. Refresh before making a change.')
    }

    return data
}

export function missingIntent(record, history, values, operationId = crypto.randomUUID()) {
    if (history.requestId !== record.id || !sameBookingVersion(record.updatedAt, history.updatedAt)) throw new Error('This booking changed. Refresh returns before flagging equipment.')

    const items = record.items.flatMap((item) => {
        const line = record.activity?.fulfillments.find((entry) => entry.request_item_id === item.id && entry.is_returnable)

        const input = values[item.id] ?? {}

        const quantity = measuredQuantity(input.quantity ?? '0', item.unit)

        if (!quantity) return []

        const flagged = history.balances.find((entry) => entry.requestItemId === item.id)?.unresolved ?? 0

        if (!line || quantity > line.qty_outstanding - flagged) throw new Error('Flag only outstanding equipment that is not already under investigation.')

        if (!input.notes?.trim() || input.notes.trim().length > 2000) throw new Error('Add investigation notes for each flagged item (up to 2,000 characters).')

        return [{ requestItemId: item.id, quantity, notes: input.notes.trim() }]
    })

    if (!items.length) throw new Error('Enter at least one missing-equipment quantity.')

    return { kind: 'missing', targetId: record.id, requestId: record.id, reference: record.reference,
        payload: { operationId, expectedUpdatedAt: history.updatedAt, items, notes: '' } }
}

export function lossIntent(record, history, values, reason, operationId = crypto.randomUUID()) {
    if (history.requestId !== record.id || !sameBookingVersion(record.updatedAt, history.updatedAt)) throw new Error('This booking changed. Refresh returns before resolving loss.')

    if (!reason.trim() || reason.trim().length > 2000) throw new Error('A loss-resolution reason is required (up to 2,000 characters).')

    const items = history.incidents.flatMap((incident) => {
        const quantity = measuredQuantity(values[incident.id] ?? '0', incident.unit)

        if (quantity > incident.unresolved) throw new Error('Loss cannot exceed the unresolved investigation quantity.')

        return quantity ? [{ missingIncidentId: incident.id, quantity }] : []
    })

    if (!items.length) throw new Error('Enter at least one loss quantity.')

    return { kind: 'loss', targetId: record.id, requestId: record.id, reference: record.reference,
        payload: { operationId, expectedUpdatedAt: history.updatedAt, items, reason: reason.trim() } }
}
