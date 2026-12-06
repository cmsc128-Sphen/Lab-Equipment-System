import test from 'node:test'

import assert from 'node:assert/strict'

import { createAdminInventoryClient } from './adminInventory.js'

import { readAdjustmentDraft, saveAdjustmentDraft, clearAdjustmentDraft } from './inventoryAdjustmentDraft.js'

function item(id) {
    return { id, name: id, unit: 'pcs', quantityScale: 100, stock: { available: 500, reserved: 100, checkedOut: 100, unusable: 100 } }
}

test('new item creation sends scaled quantities and saved settings with the staff token', async () => {
    let sent

    const client = createAdminInventoryClient({ getAccessToken: async () => 'staff',
        fetchImpl: async (url, options) => {
            sent = { url, options, body: JSON.parse(options.body) }

            return Response.json({ ok: true, item: { id: 'new-item', code: 'BEAKER', name: 'Beaker' } }, { status: 201 })
        },
    })

    // The service forwards hundredths without scaling them a second time.
    await client.createItem({ code: 'BEAKER', name: 'Beaker', type: 'equipment', categoryId: 'glassware',
        unit: 'pcs', returnPolicy: 'reusable', initialStock: 600, lowStockThreshold: 500 })

    assert.equal(sent.options.headers.Authorization, 'Bearer staff')

    assert.equal(sent.body.initialStock, 600)

    assert.equal(sent.body.lowStockThreshold, 500)

    assert.equal(sent.body.returnPolicy, 'reusable')
})

test('an empty or mismatched creation response is not treated as a saved item', async () => {
    // A proxy or incomplete upstream response must keep the form open for recovery.
    for (const body of [{}, { ok: true, item: { id: 'other', code: 'OTHER', name: 'Other' } }]) {
        const client = createAdminInventoryClient({ getAccessToken: async () => 'staff',
            fetchImpl: async () => Response.json(body),
        })

        await assert.rejects(client.createItem({ code: 'BEAKER', name: 'Beaker' }), /Unable to confirm creation/)
    }
})

test('item detail edits send tags without changing their representation', async () => {
    let sent
    const client = createAdminInventoryClient({ getAccessToken: async () => 'staff', useMock: false,
        fetchImpl: async (url, options) => {
            sent = { url, options, body: JSON.parse(options.body) }
            return Response.json({ ok: true, result: {
                itemId: 'item-1', operationId: 'operation-1', updatedAt: '2026-12-01T00:01:00Z', replayed: false,
            } })
        },
    })

    await client.updateItem({
        id: 'item-1',
        expectedUpdatedAt: '2026-12-01T00:00:00Z',
        operationId: 'operation-1',
        tags: ['glassware', 'borosilicate'],
    })

    assert.equal(sent.options.method, 'PATCH')
    assert.deepEqual(sent.body.tags, ['glassware', 'borosilicate'])
    assert.equal(sent.body.expectedUpdatedAt, '2026-12-01T00:00:00Z')
})

test('item edits cannot accept a receipt from another operation or an incomplete response', async () => {
    // A 200 response alone cannot prove that this particular edit was saved.
    for (const result of [
        {},
        { itemId: 'item', operationId: 'other', updatedAt: '2026-12-05T00:00:00Z', replayed: false },
        { itemId: 'item', operationId: 'operation', updatedAt: 'invalid', replayed: false },
    ]) {
        const client = createAdminInventoryClient({ getAccessToken: async () => 'staff',
            fetchImpl: async () => Response.json({ ok: true, result }),
        })

        await assert.rejects(client.updateItem({ id: 'item', operationId: 'operation' }),
            (error) => error.code === 'EDIT_UNCERTAIN')
    }
})

test('rationing mutation uses its guarded route and retries the exact policy operation', async () => {
    const calls = []
    const payload = {
        id: '10000000-0000-4000-8000-000000000001',
        operationId: '20000000-0000-4000-8000-000000000001',
        expectedUpdatedAt: '2026-12-01T00:00:00Z',
        isRationed: true,
        rationLimit: 200,
        rationNote: 'Two pieces per request.',
        reason: 'Protect remaining stock',
    }
    const client = createAdminInventoryClient({ getAccessToken: async () => 'staff',
        fetchImpl: async (url, options) => {
            calls.push({ url, options, body: JSON.parse(options.body) })
            if (calls.length === 1) throw new Error('Lost response')
            return Response.json({ ok: true, result: {
                itemId: payload.id,
                operationId: payload.operationId,
                updatedAt: '2026-12-01T00:01:00Z',
                replayed: true,
                policy: { isRationed: true, rationLimit: 200, rationNote: payload.rationNote },
            } })
        },
    })

    await assert.rejects(client.setRationing(payload), { code: 'RATIONING_UNCERTAIN' })
    await client.setRationing(payload)

    assert.equal(calls[0].url, `/api/admin/inventory/${payload.id}/rationing`)
    assert.equal(calls[0].options.method, 'PATCH')
    assert.equal(calls[0].options.headers.Authorization, 'Bearer staff')
    assert.deepEqual(calls[0].body, {
        operationId: payload.operationId,
        expectedUpdatedAt: payload.expectedUpdatedAt,
        isRationed: true,
        rationLimit: 200,
        rationNote: payload.rationNote,
        reason: payload.reason,
    })
    assert.deepEqual(calls[0].body, calls[1].body)
})

test('catalogue-state mutation validates its operation receipt and exposes the audit reader', async () => {
    const calls = []
    const itemId = '10000000-0000-4000-8000-000000000001'
    const operationId = '20000000-0000-4000-8000-000000000001'
    const client = createAdminInventoryClient({ getAccessToken: async () => 'staff',
        fetchImpl: async (url, options) => {
            calls.push({ url, options })
            if (url.endsWith('/active')) {
                return Response.json({ ok: true, result: {
                    itemId, operationId, updatedAt: '2026-12-01T00:01:00Z',
                    isActive: false, auditId: '30000000-0000-4000-8000-000000000001', replayed: false,
                } })
            }
            return Response.json({
                entries: [{
                    id: '30000000-0000-4000-8000-000000000001',
                    item_id: itemId,
                    action: 'retired',
                    actor_name: 'Staff User',
                    reason: 'Removed from service',
                    created_at: '2026-12-01T00:01:00Z',
                }],
                total: 1, page: 1, limit: 20, truncated: false,
            })
        },
    })

    const result = await client.setActive({
        id: itemId, operationId, expectedUpdatedAt: '2026-12-01T00:00:00Z',
        isActive: false, reason: 'Removed from service',
    })
    const audit = await client.loadAudit(itemId)

    assert.equal(result.auditId, '30000000-0000-4000-8000-000000000001')
    assert.equal(calls[0].url, `/api/admin/inventory/${itemId}/active`)
    assert.equal(calls[1].url, `/api/admin/inventory/${itemId}/audit?page=1&limit=20`)
    assert.equal(audit.entries[0].action, 'retired')
})

test('rationing mutation rejects incomplete receipts as uncertain', async () => {
    const client = createAdminInventoryClient({ getAccessToken: async () => 'staff',
        fetchImpl: async () => Response.json({ ok: true, result: {
            itemId: 'item', operationId: 'operation', updatedAt: 'invalid', replayed: false,
            policy: { isRationed: true, rationLimit: null, rationNote: 'Explain policy' },
        } }),
    })

    await assert.rejects(client.setRationing({
        id: 'item', operationId: 'operation', expectedUpdatedAt: '2026-12-01T00:00:00Z',
        isRationed: true, rationLimit: null, rationNote: 'Explain policy', reason: 'Policy',
    }), { code: 'RATIONING_UNCERTAIN' })
})

test('staff catalogue fetches later pages before returning searchable items', async () => {
    const calls = []

    const client = createAdminInventoryClient({ getAccessToken: async () => 'staff',
        fetchImpl: async (url) => {
            calls.push(url)

            const page = Number(new URL(url, 'http://localhost').searchParams.get('page'))

            return Response.json({ items: page === 1 ? Array.from({ length: 200 }, (_, index) => item(`item-${index}`)) : [item('last-item')],
                total: 201, page, limit: 200, truncated: page === 1 })
        },
    })

    const result = await client.load()

    assert.equal(result.items.length, 201)

    assert.equal(result.items[200].id, 'last-item')

    assert.equal(result.truncated, false)

    assert.equal(calls.length, 2)
})

test('duplicate or changing catalogue pages fail instead of returning partial search results', async () => {
    for (const secondPage of [
        { items: [item('first')], total: 2, page: 2, limit: 200, truncated: false },
        { items: [item('second')], total: 3, page: 2, limit: 200, truncated: false },
        { items: [], total: 2, page: 2, limit: 200, truncated: false },
    ]) {
        let page = 0

        const client = createAdminInventoryClient({ getAccessToken: async () => 'staff',
            fetchImpl: async () => Response.json(++page === 1
                ? { items: [item('first')], total: 2, page: 1, limit: 200, truncated: true } : secondPage),
        })

        await assert.rejects(client.load(), /changed|completely/)
    }
})

test('a response-lost adjustment retries the same operation and original payload', async () => {
    const calls = []

    const draft = { id: 'item', operationId: 'operation', adjustmentType: 'add', quantity: 100,
        expectedUpdatedAt: '2026-11-30T00:00:00Z', reason: 'Test restock' }

    const client = createAdminInventoryClient({ getAccessToken: async () => 'staff',
        fetchImpl: async (_url, options) => {
            calls.push(JSON.parse(options.body))

            if (calls.length === 1) throw new Error('Lost response')

            return Response.json({ ok: true, result: { itemId: 'item', updatedAt: '2026-11-30T00:01:00Z', replayed: true } })
        },
    })

    await assert.rejects(client.adjustStock(draft), { code: 'ADJUST_UNCERTAIN' })

    await client.adjustStock(draft)

    assert.deepEqual(calls[0], calls[1])

    assert.equal(calls[1].operationId, draft.operationId)
})

test('pending adjustment intent survives reopening and stays scoped to its account and item', () => {
    const data = new Map()

    const storage = { getItem: (key) => data.get(key), setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) }

    const draft = { id: 'item', operationId: 'operation', adjustmentType: 'remove', quantity: 100,
        expectedUpdatedAt: '2026-11-30T00:00:00Z', reason: 'Test removal' }

    saveAdjustmentDraft('staff-a', draft, storage)

    assert.deepEqual(readAdjustmentDraft('staff-a', 'item', storage), draft)

    assert.equal(readAdjustmentDraft('staff-b', 'item', storage), null)

    assert.equal(readAdjustmentDraft('staff-a', 'other-item', storage), null)

    clearAdjustmentDraft('staff-a', 'item', storage)

    assert.equal(readAdjustmentDraft('staff-a', 'item', storage), null)
})


test('legacy mock options cannot bypass staff authentication or report fake saves', async () => {
    let fetches = 0

    const client = createAdminInventoryClient({
        useMock: true,
        getAccessToken: async () => null,
        fetchImpl: async () => {
            fetches += 1

            throw new Error('Unauthenticated calls must stop before fetching')
        },
    })

    // An old caller or local configuration must never create a pretend success.
    await assert.rejects(client.load(), /must be signed in/)

    await assert.rejects(client.loadCategories(), /must be signed in/)

    await assert.rejects(client.adjustStock({ id: 'item' }), /must be signed in/)

    await assert.rejects(client.createItem({ code: 'BEAKER', name: 'Beaker' }), /must be signed in/)

    await assert.rejects(client.updateItem({ id: 'item' }), /must be signed in/)

    assert.equal(fetches, 0)
})
