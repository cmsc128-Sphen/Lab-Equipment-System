import test from 'node:test'

import assert from 'node:assert/strict'

import {
    clearInventoryLifecycleDraft,
    readInventoryLifecycleDraft,
    saveInventoryLifecycleDraft,
} from './inventoryLifecycleDraft.js'

const itemId = '10000000-0000-4000-8000-000000000001'
const rationingDraft = {
    itemId,
    operationId: '20000000-0000-4000-8000-000000000001',
    expectedUpdatedAt: '2026-12-05T00:00:00Z',
    reason: 'Protect limited stock',
    isRationed: true,
    rationLimit: 200,
    rationNote: 'Limit requests to two pieces.',
}

function storage() {
    const values = new Map()
    return {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: (key) => values.delete(key),
    }
}

test('rationing and active-state recovery is account-, item-, and operation-scoped', () => {
    const saved = storage()
    const activeDraft = {
        itemId,
        operationId: '30000000-0000-4000-8000-000000000001',
        expectedUpdatedAt: rationingDraft.expectedUpdatedAt,
        reason: 'Retired pending inspection',
        isActive: false,
    }

    saveInventoryLifecycleDraft('staff-one', itemId, 'rationing', rationingDraft, saved)
    saveInventoryLifecycleDraft('staff-one', itemId, 'active', activeDraft, saved)

    assert.deepEqual(readInventoryLifecycleDraft('staff-one', itemId, 'rationing', saved), rationingDraft)
    assert.deepEqual(readInventoryLifecycleDraft('staff-one', itemId, 'active', saved), activeDraft)
    assert.equal(readInventoryLifecycleDraft('staff-two', itemId, 'rationing', saved), null)
    assert.equal(readInventoryLifecycleDraft('staff-one', 'other-item', 'rationing', saved), null)

    clearInventoryLifecycleDraft('staff-one', itemId, 'active', saved)
    assert.equal(readInventoryLifecycleDraft('staff-one', itemId, 'active', saved), null)
    assert.deepEqual(readInventoryLifecycleDraft('staff-one', itemId, 'rationing', saved), rationingDraft)
})

test('an unresolved lifecycle payload cannot be replaced and must survive storage verification', () => {
    const saved = storage()
    saveInventoryLifecycleDraft('staff', itemId, 'rationing', rationingDraft, saved)

    assert.throws(() => saveInventoryLifecycleDraft('staff', itemId, 'rationing',
        { ...rationingDraft, rationLimit: 300 }, saved), /unresolved/)
    assert.deepEqual(readInventoryLifecycleDraft('staff', itemId, 'rationing', saved), rationingDraft)
    assert.throws(() => saveInventoryLifecycleDraft('staff', itemId, 'active', {
        itemId, operationId: '40000000-0000-4000-8000-000000000001',
        expectedUpdatedAt: rationingDraft.expectedUpdatedAt, reason: 'Disable', isActive: 'false',
    }, saved), /unreadable/)
    assert.throws(() => saveInventoryLifecycleDraft('staff', itemId, 'active', {
        itemId, operationId: '40000000-0000-4000-8000-000000000001',
        expectedUpdatedAt: rationingDraft.expectedUpdatedAt, reason: 'Disable', isActive: false,
    }, {
        getItem: () => null,
        setItem: () => {},
    }), /persist/)
})
