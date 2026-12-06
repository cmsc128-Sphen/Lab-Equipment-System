const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const prefix = (accountId) => `les-return-operation:${encodeURIComponent(accountId)}:`

export function measuredQuantity(value, unit) {
    const valid = unit === 'pcs' ? /^(?:0|[1-9]\d*)$/.test(String(value))
        : /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(String(value))

    if (!valid) throw new Error(unit === 'pcs' ? 'Enter a whole-number equipment count.' : 'Enter a chemical amount with up to two decimal places.')

    const quantity = Math.round(Number(value) * 100)

    if (!Number.isSafeInteger(quantity) || quantity < 0) throw new Error('Enter a valid quantity within the supported range.')

    return quantity
}

export function inspectionIntent(report, values, notes, operationId = crypto.randomUUID()) {
    const items = report.items.map((line) => {
        const input = values[line.id] ?? {}

        const good = measuredQuantity(input.good ?? '', line.unit)

        const damaged = measuredQuantity(input.damaged ?? '', line.unit)

        const notReceived = measuredQuantity(input.notReceived ?? '', line.unit)

        if (good + damaged + notReceived !== line.qty_reported) throw new Error('Good, damaged and not received must add up to the reported quantity for each line.')

        if ((damaged > 0 || notReceived > 0) && !input.notes?.trim()) throw new Error('Add line notes for damaged or not-received equipment.')

        return { returnItemId: line.id, good, damaged, notReceived, notes: input.notes?.trim() ?? '' }
    })

    const intent = { kind: 'inspection', targetId: report.id, requestId: report.request_id,
        reference: report.return_no, payload: { operationId, expectedUpdatedAt: report.updated_at, items, notes: notes.trim() } }

    validateIntent(intent)

    return intent
}

export function chemicalIntent(record, values, notes, operationId = crypto.randomUUID()) {
    const items = record.items.flatMap((item) => {
        const issued = record.activity?.fulfillments.find((line) => line.request_item_id === item.id)

        const saved = record.activity?.chemicalUsages.find((usage) => usage.request_item_id === item.id)?.revision

        if (item.type !== 'chemical' || !issued?.qty_issued || saved) return []

        const input = values[item.id] ?? {}

        const used = measuredQuantity(input.used ?? '', item.unit)

        const discarded = measuredQuantity(input.discarded ?? '', item.unit)

        if (used + discarded !== issued.qty_issued) throw new Error('Used plus discarded must equal the actual chemical quantity issued.')

        return [{ requestItemId: item.id, used, discarded, notes: notes.trim() }]
    })

    if (!items.length) throw new Error('There are no unreconciled issued chemicals.')

    const intent = { kind: 'chemical', targetId: record.id, requestId: record.id, reference: record.reference,
        payload: { operationId, expectedUpdatedAt: record.updatedAt, items, notes: notes.trim() } }

    validateIntent(intent)

    return intent
}

export function handoverIntent(record, values, notes, operationId = crypto.randomUUID()) {
    const items = record.items.flatMap((item) => {
        const fulfillment = record.activity?.fulfillments.find((line) => line.request_item_id === item.id)

        if (!fulfillment?.is_returnable || fulfillment.qty_outstanding <= 0) return []

        const input = values[item.id] ?? {}

        const good = measuredQuantity(input.good ?? '', item.unit)

        const damaged = measuredQuantity(input.damaged ?? '', item.unit)

        if (good + damaged > fulfillment.qty_outstanding) throw new Error('Received quantities exceed the outstanding equipment. Refresh and check the count.')

        if (damaged > 0 && !input.notes?.trim()) throw new Error('Add line notes for damaged equipment.')

        return good + damaged > 0 ? [{ requestItemId: item.id, good, damaged, notes: input.notes?.trim() ?? '' }] : []
    })

    if (!items.length) throw new Error('Enter at least one physically received item. Other quantities stay outstanding.')

    const intent = { kind: 'handover', targetId: record.id, requestId: record.id, reference: record.reference,
        payload: { operationId, expectedUpdatedAt: record.updatedAt, items, notes: notes.trim() } }

    validateIntent(intent)

    return intent
}

function validateIntent(intent) {
    const body = intent?.payload

    const investigation = ['missing', 'loss'].includes(intent?.kind)

    const note = intent?.kind === 'loss' ? body?.reason : body?.notes

    if (!['inspection', 'handover', 'chemical', 'missing', 'loss'].includes(intent?.kind) || !uuid.test(intent.targetId ?? '') || !uuid.test(intent.requestId ?? '')
        || (intent.kind !== 'inspection' && intent.targetId !== intent.requestId)
        || typeof intent.reference !== 'string' || !uuid.test(body?.operationId ?? '')
        || typeof body.expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(body.expectedUpdatedAt))
        || typeof note !== 'string' || note.length > 2000 || (intent.kind === 'loss' && !note.trim())
        || !Array.isArray(body.items) || !body.items.length || body.items.length > 100) throw new Error('Saved return operation is invalid. Check its outcome before discarding it.')

    const idKey = intent.kind === 'inspection' ? 'returnItemId' : intent.kind === 'loss' ? 'missingIncidentId' : 'requestItemId'

    const fields = investigation ? ['quantity'] : intent.kind === 'inspection' ? ['good', 'damaged', 'notReceived'] : intent.kind === 'handover' ? ['good', 'damaged'] : ['used', 'discarded']

    if (new Set(body.items.map((line) => line[idKey])).size !== body.items.length
        || body.items.some((line) => !uuid.test(line[idKey] ?? '')
            || (intent.kind !== 'loss' && (typeof line.notes !== 'string' || line.notes.length > 2000))
            || (intent.kind === 'missing' && !line.notes?.trim())
            || fields.some((field) => !Number.isSafeInteger(line[field]) || line[field] < (investigation ? 1 : 0)))) throw new Error('Saved return quantities are invalid.')
}

export function readReturnOperations(accountId, storage = globalThis.localStorage) {
    const operations = []

    for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index)

        if (!key?.startsWith(prefix(accountId))) continue

        try {
            const intent = JSON.parse(storage.getItem(key))

            validateIntent(intent)

            if (key !== prefix(accountId) + intent.payload.operationId) throw new Error('Wrong operation key')

            operations.push({ key, intent })
        } catch {
            operations.push({ key, intent: null })
        }
    }

    return operations
}

export function saveReturnOperation(accountId, intent, storage = globalThis.localStorage) {
    validateIntent(intent)

    const key = prefix(accountId) + intent.payload.operationId

    const saved = storage.getItem(key)

    if (saved !== null && saved !== JSON.stringify(intent)) throw new Error('This operation key already belongs to different details.')

    storage.setItem(key, JSON.stringify(intent))

    if (storage.getItem(key) !== JSON.stringify(intent)) throw new Error('Could not persist the return recovery copy.')

    return key
}

export function clearReturnOperation(accountId, key, storage = globalThis.localStorage) {
    if (!key.startsWith(prefix(accountId))) throw new Error('Wrong account operation')

    storage.removeItem(key)
}

export async function sendReturnOperation(intent, { getAccessToken, signal, fetchImpl = fetch }) {
    validateIntent(intent)

    const token = await getAccessToken()

    if (!token) throw Object.assign(new Error('Sign in again, then check this same saved operation.'), { code: 'UNAUTHENTICATED' })

    signal?.throwIfAborted()

    const endpoint = intent.kind === 'inspection' ? `/returns/${intent.targetId}/inspection`
        : `/bookings/${intent.targetId}/${{ handover: 'returns', chemical: 'chemical-usage', missing: 'missing', loss: 'loss' }[intent.kind]}`

    let response

    try {
        response = await fetchImpl(`/api/admin${endpoint}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(intent.payload), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000) })
    } catch {
        throw new Error('The change may already be saved. Check the original operation before trying a new save.')
    }

    const body = await response.json().catch(() => null)

    if (response.status === 401) throw Object.assign(new Error('Your session expired. Sign in again and check the same saved operation.'), { code: 'UNAUTHENTICATED' })

    if (!response.ok) {
        const definitive = [400, 403, 404, 409].includes(response.status)
            && ['LIFECYCLE_STALE', 'LIFECYCLE_INVALID', 'LIFECYCLE_QUANTITY', 'LIFECYCLE_STATE', 'LIFECYCLE_FORBIDDEN', 'LIFECYCLE_NOT_FOUND'].includes(body?.error?.code)
            && !(['missing', 'loss'].includes(intent.kind) && response.status === 403)

        throw Object.assign(new Error(body?.error?.message || 'Unable to confirm the saved change. Check the original operation.'), { code: body?.error?.code, definitive })
    }

    const result = body?.result

    if (body?.ok !== true || result?.operationId !== intent.payload.operationId || result?.requestId !== intent.requestId
        || typeof result.replayed !== 'boolean' || !Number.isFinite(Date.parse(result.updatedAt))
        || !['claimed', 'return_pending', 'closed'].includes(result.bookingStatus)
        || (intent.kind === 'inspection' && (result.returnId !== intent.targetId || result.status !== 'inspected'))
        || (intent.kind === 'handover' && (!uuid.test(result.returnId ?? '') || !uuid.test(result.inspectionId ?? '') || result.status !== 'inspected'))
        || (intent.kind === 'chemical' && !Array.isArray(result.usages))
        || (['missing', 'loss'].includes(intent.kind) && (!Array.isArray(result.incidents) || result.incidents.length !== intent.payload.items.length
            || new Set(result.incidents.map((line) => line.incidentId)).size !== result.incidents.length
            || result.incidents.some((line) => !uuid.test(line.incidentId ?? '') || !Number.isSafeInteger(line.unresolvedQuantity) || line.unresolvedQuantity < 0
                || (intent.kind === 'loss' && !intent.payload.items.some((item) => item.missingIncidentId === line.incidentId)))))) throw new Error('The save response could not be confirmed. Check the original operation.')

    return result
}
