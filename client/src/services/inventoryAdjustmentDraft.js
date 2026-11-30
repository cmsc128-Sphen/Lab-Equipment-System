function draftKey(profileId, itemId) {
    return `les-stock-adjustment:${profileId}:${itemId}`
}

export function readAdjustmentDraft(profileId, itemId, storage = localStorage) {
    const saved = storage.getItem(draftKey(profileId, itemId))

    if (!saved) return null

    const draft = JSON.parse(saved)

    if (draft.id !== itemId || typeof draft.operationId !== 'string'
        || !['add', 'remove'].includes(draft.adjustmentType)
        || !Number.isSafeInteger(draft.quantity) || draft.quantity <= 0
        || typeof draft.reason !== 'string' || typeof draft.expectedUpdatedAt !== 'string') {
        throw new Error('Saved stock adjustment could not be read. Reconcile its outcome before making another change.')
    }

    return draft
}

export function saveAdjustmentDraft(profileId, draft, storage = localStorage) {
    storage.setItem(draftKey(profileId, draft.id), JSON.stringify(draft))
}

export function clearAdjustmentDraft(profileId, itemId, storage = localStorage) {
    storage.removeItem(draftKey(profileId, itemId))
}
