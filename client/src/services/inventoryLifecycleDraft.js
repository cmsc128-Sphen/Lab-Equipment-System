const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const operations = new Set(['rationing', 'active'])

function draftKey(profileId, itemId, operation) {
    if (!profileId) throw new Error('Sign in before changing inventory policies.')
    if (!operations.has(operation)) throw new Error('Unknown inventory policy operation.')

    return `les-inventory-lifecycle:${encodeURIComponent(profileId)}:${itemId}:${operation}`
}

function validate(profileId, itemId, operation, draft) {
    const commonInvalid = !draft || draft.itemId !== itemId || !uuid.test(itemId)
        || !uuid.test(draft.operationId ?? '')
        || typeof draft.expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(draft.expectedUpdatedAt))
        || typeof draft.reason !== 'string' || draft.reason.trim().length < 1 || draft.reason.length > 2000

    const operationInvalid = operation === 'rationing'
        ? Object.keys(draft ?? {}).some((field) => !['itemId', 'operationId', 'expectedUpdatedAt', 'reason',
            'isRationed', 'rationLimit', 'rationNote'].includes(field))
            || typeof draft?.isRationed !== 'boolean'
            || (draft?.rationLimit !== null && (!Number.isSafeInteger(draft?.rationLimit) || draft.rationLimit < 1))
            || typeof draft?.rationNote !== 'string' || draft.rationNote.length > 1000
            || (!draft.isRationed && (draft.rationLimit !== null || draft.rationNote !== ''))
            || (draft.isRationed && !draft.rationNote.trim())
        : Object.keys(draft ?? {}).some((field) => !['itemId', 'operationId', 'expectedUpdatedAt', 'reason', 'isActive'].includes(field))
            || typeof draft?.isActive !== 'boolean'

    if (commonInvalid || operationInvalid) {
        throw new Error('Saved inventory change is unreadable. Reconcile its outcome before discarding it.')
    }

    draftKey(profileId, itemId, operation)
}

export function readInventoryLifecycleDraft(profileId, itemId, operation, storage = localStorage) {
    const saved = storage.getItem(draftKey(profileId, itemId, operation))

    if (!saved) return null

    const draft = JSON.parse(saved)
    validate(profileId, itemId, operation, draft)

    return draft
}

export function saveInventoryLifecycleDraft(profileId, itemId, operation, draft, storage = localStorage) {
    validate(profileId, itemId, operation, draft)

    const storageKey = draftKey(profileId, itemId, operation)
    const serialized = JSON.stringify(draft)
    const existing = storage.getItem(storageKey)

    if (existing !== null && existing !== serialized) {
        throw new Error('Another unresolved inventory change must be confirmed first.')
    }

    storage.setItem(storageKey, serialized)

    if (storage.getItem(storageKey) !== serialized) {
        throw new Error('Unable to persist inventory-change recovery.')
    }
}

export function clearInventoryLifecycleDraft(profileId, itemId, operation, storage = localStorage) {
    storage.removeItem(draftKey(profileId, itemId, operation))
}
