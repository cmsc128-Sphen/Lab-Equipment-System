const prefix = 'les-pickup-attempt:'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function accountPrefix(profileId) {
    if (typeof profileId !== 'string' || !profileId.trim()) throw new Error('Sign in before confirming pickup.')

    return `${prefix}${encodeURIComponent(profileId)}:`
}

function validIntent(intent) {
    return intent && uuidPattern.test(intent.requestId ?? '') && uuidPattern.test(intent.operationId ?? '')
        && typeof intent.requestReference === 'string'
        && typeof intent.expectedUpdatedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(intent.expectedUpdatedAt)
        && Number.isFinite(Date.parse(intent.expectedUpdatedAt))
        && typeof intent.notes === 'string' && intent.notes.length <= 2000
        && Array.isArray(intent.items) && intent.items.length > 0 && intent.items.length <= 100
        && intent.items.every((line) => uuidPattern.test(line?.requestItemId ?? '') && Number.isSafeInteger(line.quantity) && line.quantity >= 0)
        && intent.items.some((line) => line.quantity > 0)
        && new Set(intent.items.map((line) => line.requestItemId.toLowerCase())).size === intent.items.length
}

export function createPickupIntent(booking, issuedQuantities, notes, operationId = crypto.randomUUID()) {
    const approvedItems = booking.items.filter((item) => item.allocated > 0)

    const items = approvedItems.map((item) => {
        const scaled = issuedQuantities[item.id] * 100

        const rounded = Math.round(scaled)

        if (!Number.isFinite(scaled) || Math.abs(scaled - rounded) > 0.0001
            || !Number.isSafeInteger(rounded) || rounded < 0
            || (item.unit === 'pcs' && rounded % 100 !== 0)
            || rounded > Math.round(item.allocated * 100)) {
            throw new Error('Issued quantities must be zero or less than the allocation, using whole pieces and at most two decimal places.')
        }

        return { requestItemId: item.id, quantity: rounded }
    })

    if (!items.some((item) => item.quantity > 0)) {
        throw new Error('Confirm at least one issued item. Use cancellation for an all-zero handover.')
    }

    if (typeof notes !== 'string' || notes.length > 2000) throw new Error('Use pickup notes of at most 2,000 characters.')

    if (items.some((item, index) => item.quantity < Math.round(approvedItems[index].allocated * 100)) && !notes.trim()) {
        throw new Error('Enter notes when any approved quantity is reduced during pickup.')
    }

    const intent = {
        requestId: booking.id,
        requestReference: booking.requestNumber,
        operationId,
        expectedUpdatedAt: booking.updatedAt,
        items,
        notes: notes.trim(),
    }

    if (!validIntent(intent)) throw new Error('The pickup details could not be prepared. Refresh the booking.')

    return intent
}

export function pickupPayload(intent) {
    if (!validIntent(intent)) throw new Error('The saved pickup could not be read. Check its outcome before starting another operation.')

    const { operationId, expectedUpdatedAt, items, notes } = intent

    return { operationId, expectedUpdatedAt, items, notes }
}

export function readPickupAttempts(profileId, storage = globalThis.localStorage) {
    const ownPrefix = accountPrefix(profileId)

    const attempts = []

    for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index)

        if (!key?.startsWith(ownPrefix)) continue

        const operationKey = key.slice(ownPrefix.length)

        try {
            const intent = JSON.parse(storage.getItem(key))

            if (!validIntent(intent) || intent.operationId !== operationKey) throw new Error('Invalid saved pickup')

            attempts.push({ operationKey, intent })
        } catch {
            attempts.push({ operationKey, intent: null })
        }
    }

    return attempts
}

export function savePickupAttempt(profileId, intent, storage = globalThis.localStorage) {
    pickupPayload(intent)

    const key = `${accountPrefix(profileId)}${intent.operationId}`

    const saved = storage.getItem(key)

    const serialized = JSON.stringify(intent)

    if (saved !== null && saved !== serialized) throw new Error('This pickup key already has different saved details. Reconcile it first.')

    // Separate operation keys preserve both intents if two tabs start a check for the same booking.
    storage.setItem(key, serialized)
}

export function clearPickupAttempt(profileId, operationKey, storage = globalThis.localStorage) {
    storage.removeItem(`${accountPrefix(profileId)}${operationKey}`)
}
