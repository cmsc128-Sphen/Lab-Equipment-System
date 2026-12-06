import test from 'node:test'

import assert from 'node:assert/strict'

import { missingIntent, lossIntent, sameBookingVersion, readMissingEquipment } from './missingEquipment.js'

import { saveReturnOperation, readReturnOperations, sendReturnOperation } from './returnOperations.js'

const requestId = '11111111-1111-4111-8111-111111111111'

const lineId = '22222222-2222-4222-8222-222222222222'

const incidentId = '33333333-3333-4333-8333-333333333333'

const operationId = '44444444-4444-4444-8444-444444444444'

const version = '2026-12-04T00:00:00.123456+00:00'

const record = { id: requestId, reference: 'REQ-1', updatedAt: version, items: [{ id: lineId, name: 'Beaker', unit: 'pcs' }],
    activity: { fulfillments: [{ request_item_id: lineId, is_returnable: true, qty_outstanding: 300 }] } }

const history = { requestId, updatedAt: version, balances: [{ requestItemId: lineId, unresolved: 100 }],
    incidents: [{ id: incidentId, requestItemId: lineId, name: 'Beaker', unit: 'pcs', unresolved: 100 }] }

test('missing flags exclude already investigated equipment and require whole counts, notes and matching microseconds', () => {
    // Two unflagged pieces remain; the third is already under investigation.
    const intent = missingIntent(record, history, { [lineId]: { quantity: '2', notes: 'Not found on shelf' } }, operationId)

    assert.deepEqual(intent.payload.items, [{ requestItemId: lineId, quantity: 200, notes: 'Not found on shelf' }])

    assert.equal(intent.payload.expectedUpdatedAt, version)

    assert.throws(() => missingIntent(record, history, { [lineId]: { quantity: '3', notes: 'Missing' } }), /not already/)

    assert.throws(() => missingIntent(record, history, { [lineId]: { quantity: '1' } }), /notes/)

    assert.throws(() => missingIntent(record, history, { [lineId]: { quantity: '1.5', notes: 'Missing' } }), /whole-number/)

    assert.throws(() => missingIntent(record, { ...history, updatedAt: version.replace('123456', '123457') }, {}), /changed/)

    assert.equal(sameBookingVersion(version, version.replace('+00:00', 'Z')), true)
})

test('loss previews require a reason and cannot exceed the selected incident balance', () => {
    const intent = lossIntent(record, history, { [incidentId]: '1' }, 'Confirmed unrecoverable', operationId)

    assert.deepEqual(intent.payload.items, [{ missingIncidentId: incidentId, quantity: 100 }])

    assert.equal(intent.payload.reason, 'Confirmed unrecoverable')

    assert.equal(intent.payload.notes, undefined)

    assert.throws(() => lossIntent(record, history, { [incidentId]: '2' }, 'Loss'), /cannot exceed/)

    assert.throws(() => lossIntent(record, history, { [incidentId]: '1' }, '  '), /reason/)
})

test('uncertain missing and loss saves preserve the exact account-scoped payload and replay receipt', async () => {
    for (const intent of [missingIntent(record, history, { [lineId]: { quantity: '1', notes: 'Investigating' } }, operationId),
        lossIntent(record, history, { [incidentId]: '1' }, 'Confirmed loss', operationId)]) {
        // Use another account to prove recovery does not bleed across sign-ins.
        const entries = new Map()

        const storage = { get length() { return entries.size }, key: (index) => [...entries.keys()][index],
            getItem: (key) => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value) }

        saveReturnOperation('staff-a', intent, storage)

        assert.deepEqual(readReturnOperations('staff-a', storage)[0].intent, intent)

        assert.deepEqual(readReturnOperations('staff-b', storage), [])

        await assert.rejects(sendReturnOperation(intent, { getAccessToken: async () => 'token', fetchImpl: async () => { throw new Error('lost response') } }), /already be saved/)

        const result = await sendReturnOperation(intent, { getAccessToken: async () => 'token', fetchImpl: async (path, options) => {
            assert.equal(path, `/api/admin/bookings/${requestId}/${intent.kind}`)

            assert.deepEqual(JSON.parse(options.body), intent.payload)

            return Response.json({ ok: true, result: { requestId, operationId, updatedAt: version, bookingStatus: 'claimed', replayed: true,
                incidents: [{ incidentId, unresolvedQuantity: 0 }] } })
        } })

        assert.equal(result.replayed, true)

        // A role change cannot prove an earlier save did not commit.
        await assert.rejects(sendReturnOperation(intent, { getAccessToken: async () => 'token', fetchImpl: async () => Response.json(
            { error: { code: 'LIFECYCLE_FORBIDDEN' } }, { status: 403 },
        ) }), (error) => error.definitive === false)
    }
})

test('missing history uses the owner route, bounded pages, no cache and rejects incomplete pages', async () => {
    const empty = { requestId, reference: 'REQ-1', updatedAt: version, at: null, page: 1, limit: 20, total: 0, balances: [], incidents: [] }

    const result = await readMissingEquipment(requestId, { staff: false, getAccessToken: async () => 'token', fetchImpl: async (url, options) => {
        assert.equal(url, `/api/bookings/${requestId}/missing?page=1&limit=20`)

        assert.equal(options.cache, 'no-store')

        return Response.json(empty)
    } })

    assert.equal(result.total, 0)

    await assert.rejects(readMissingEquipment(requestId, { getAccessToken: async () => 'token', fetchImpl: async () => Response.json({ ...empty, total: 1 }) }), /incomplete/)
})
