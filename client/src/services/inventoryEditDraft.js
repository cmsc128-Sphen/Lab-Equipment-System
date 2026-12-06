const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const fields = ['id', 'operationId', 'expectedUpdatedAt', 'name', 'specification', 'location',
    'lowStockThreshold', 'tags', 'rationed', 'rationLimit', 'rationExplanation', 'reason']

function key(accountId, itemId) {
    if (!accountId) throw new Error('Sign in before editing inventory.')

    return `les-item-edit:${encodeURIComponent(accountId)}:${itemId}`
}

function validate(draft, itemId) {
    if (!draft || draft.id !== itemId || !uuid.test(draft.id) || !uuid.test(draft.operationId ?? '')
        || typeof draft.expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(draft.expectedUpdatedAt))
        || Object.keys(draft).some((field) => !fields.includes(field))
        || !['name', 'specification', 'location', 'lowStockThreshold', 'tags'].some((field) => Object.hasOwn(draft, field))
        || ['name', 'specification', 'location', 'reason'].some((field) => draft[field] !== undefined && typeof draft[field] !== 'string')
        || (draft.lowStockThreshold !== undefined && (!Number.isSafeInteger(draft.lowStockThreshold) || draft.lowStockThreshold < 0))
        || (draft.tags !== undefined && (!Array.isArray(draft.tags) || draft.tags.length > 20 || draft.tags.some((tag) => typeof tag !== 'string' || !tag.trim())))
        || (draft.rationed !== undefined && typeof draft.rationed !== 'boolean')
        || (draft.rationLimit !== undefined && draft.rationLimit !== null
            && (!Number.isSafeInteger(draft.rationLimit) || draft.rationLimit < 1))
        || (draft.rationExplanation !== undefined && (typeof draft.rationExplanation !== 'string'
            || draft.rationExplanation.trim().length > 1000))) {
        throw new Error('Saved item edit is unreadable. Review its outcome before discarding it.')
    }
}

export function readEditDraft(accountId, itemId, storage = localStorage) {
    const saved = storage.getItem(key(accountId, itemId))

    if (!saved) return null

    const draft = JSON.parse(saved)

    validate(draft, itemId)

    return draft
}

export function saveEditDraft(accountId, draft, storage = localStorage) {
    validate(draft, draft.id)

    const storageKey = key(accountId, draft.id)

    const serialized = JSON.stringify(draft)

    const existing = storage.getItem(storageKey)

    if (existing !== null && existing !== serialized) throw new Error('Another unresolved item edit must be checked first.')

    storage.setItem(storageKey, serialized)

    if (storage.getItem(storageKey) !== serialized) throw new Error('Unable to persist item-edit recovery.')
}

export function clearEditDraft(accountId, itemId, storage = localStorage) {
    storage.removeItem(key(accountId, itemId))
}
