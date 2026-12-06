import test from 'node:test'

import assert from 'node:assert/strict'

import { correctionIntent, saveCorrection, readCorrection } from './conditionHistory.js'

const requestId = '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc'

const usage = { id: '5f2a0475-8759-41a6-b0d2-58de0ff0fafe', unit: 'mL', qty_issued: 10000, updated_at: '2026-12-02T00:00:00Z' }

test('chemical corrections use the usage version and conserve actual issued quantity', () => {
    const intent = correctionIntent(requestId, usage, '80.25', '19.75', 'Corrected measurement')

    assert.equal(intent.payload.expectedUpdatedAt, usage.updated_at)

    assert.equal(intent.payload.used + intent.payload.discarded, usage.qty_issued)

    assert.throws(() => correctionIntent(requestId, usage, '80', '19', 'Count mismatch'), /must equal/)

    assert.throws(() => correctionIntent(requestId, usage, '80.001', '19.999', 'Invalid precision'))

    assert.throws(() => correctionIntent(requestId, usage, '80', '20', ''), /unreadable/)
})

test('chemical correction recovery survives reloading only for its account and request', () => {
    const values = new Map()

    const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }

    const intent = correctionIntent(requestId, usage, '80', '20', 'Verified measurement')

    saveCorrection('admin-one', intent, storage)

    assert.deepEqual(readCorrection('admin-one', requestId, storage), intent)

    assert.equal(readCorrection('admin-two', requestId, storage), null)
})
