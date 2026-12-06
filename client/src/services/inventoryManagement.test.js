import test from 'node:test'

import assert from 'node:assert/strict'

import { createInventoryManagementClient, saveInventoryOperation, readInventoryOperation, clearInventoryOperation } from './inventoryManagement.js'

const id = '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc'

const operationId = '5f2a0475-8759-41a6-b0d2-58de0ff0fafe'

function storage() {
    const values = new Map()

    return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) }
}

const intent = { kind: 'active', itemId: id, payload: { operationId, expectedUpdatedAt: '2026-12-01T00:00:00Z', isActive: false, reason: 'Retired safely' } }

test('inventory recovery is account-scoped and cannot replace an unresolved operation', () => {
    const saved = storage()

    // A lost response must retain exactly the original operation, including its version.
    saveInventoryOperation('first-staff', intent, saved)

    assert.deepEqual(readInventoryOperation('first-staff', id, saved), intent)

    assert.equal(readInventoryOperation('second-staff', id, saved), null)

    assert.throws(() => saveInventoryOperation('first-staff', { ...intent, payload: { ...intent.payload, isActive: true } }, saved))

    clearInventoryOperation('first-staff', id, saved)

    assert.equal(readInventoryOperation('first-staff', id, saved), null)
})

test('inventory saves require an identity-matching receipt and never automatically retry writes', async () => {
    let calls = 0

    const client = createInventoryManagementClient({ getAccessToken: async () => 'test-token', fetchImpl: async (_url, options) => {
        calls += 1

        assert.deepEqual(JSON.parse(options.body), intent.payload)

        return Response.json({ ok: true, result: { itemId: id, operationId, updatedAt: '2026-12-02T00:00:00Z', replayed: true, isActive: true } })
    } })

    await assert.rejects(client.send(intent), /could not be confirmed/)

    assert.equal(calls, 1)
})
