import test from 'node:test'

import assert from 'node:assert/strict'

import { readEditDraft, saveEditDraft, clearEditDraft } from './inventoryEditDraft.js'

const draft = {
    id: '10000000-0000-4000-8000-000000000001',
    operationId: '20000000-0000-4000-8000-000000000001',
    expectedUpdatedAt: '2026-12-05T00:00:00Z',
    name: 'Updated beaker',
    tags: ['glassware'],
    rationed: true,
    rationLimit: 200,
    rationExplanation: 'Limit requests to two pieces.',
}

function storage() {
    const values = new Map()

    return {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: (key) => values.delete(key),
    }
}

test('an unresolved edit retains the exact intent for its account and item', () => {
    const saved = storage()

    // A different account cannot restore or erase the original account's edit.
    saveEditDraft('staff-one', draft, saved)

    assert.deepEqual(readEditDraft('staff-one', draft.id, saved), draft)
    assert.equal(readEditDraft('staff-two', draft.id, saved), null)
    assert.equal(readEditDraft('staff-one', draft.operationId, saved), null)

    clearEditDraft('staff-two', draft.id, saved)

    assert.deepEqual(readEditDraft('staff-one', draft.id, saved), draft)

    clearEditDraft('staff-one', draft.id, saved)

    assert.equal(readEditDraft('staff-one', draft.id, saved), null)
})

test('a retry cannot replace an unresolved edit with a new payload or operation', () => {
    const saved = storage()

    saveEditDraft('staff', draft, saved)
    saveEditDraft('staff', draft, saved)

    // Reusing the form with changed fields must not destroy its recovery copy.
    assert.throws(() => saveEditDraft('staff', { ...draft, name: 'Different' }, saved), /unresolved/)
    assert.deepEqual(readEditDraft('staff', draft.id, saved), draft)
})

test('blocked storage, corrupted copies and stock fields cannot masquerade as durable edits', () => {
    // Storage must confirm the write before the caller sends the mutation.
    assert.throws(() => saveEditDraft('staff', draft, {
        getItem: () => null,
        setItem: () => {},
    }), /persist/)

    assert.throws(() => readEditDraft('staff', draft.id, { getItem: () => '{' }))
    assert.throws(() => saveEditDraft('staff', { ...draft, available: 500 }, storage()), /unreadable/)
    assert.throws(() => saveEditDraft('staff', { ...draft, rationLimit: 1.5 }, storage()), /unreadable/)
    assert.throws(() => saveEditDraft('', draft, storage()), /Sign in/)
})
