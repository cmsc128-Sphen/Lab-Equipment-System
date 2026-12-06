import test from 'node:test'

import assert from 'node:assert/strict'

import { measuredQuantity, inspectionIntent, handoverIntent, chemicalIntent, saveReturnOperation, readReturnOperations, clearReturnOperation, sendReturnOperation } from './returnOperations.js'

const requestId = '11111111-1111-4111-8111-111111111111'

const reportId = '22222222-2222-4222-8222-222222222222'

const lineId = '33333333-3333-4333-8333-333333333333'

const operationId = '44444444-4444-4444-8444-444444444444'

const version = '2026-12-04T00:00:00.123456+00:00'

const report = { id: reportId, request_id: requestId, return_no: 'RET-1', updated_at: version, items: [{ id: lineId, request_item_id: lineId, unit: 'pcs', qty_reported: 300 }] }

function storage() {
    const data = new Map()

    return { get length() { return data.size }, key: (index) => [...data.keys()][index], getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) }
}

function intent() {
    return inspectionIntent(report, { [lineId]: { good: '1', damaged: '1', notReceived: '1', notes: 'Cracked glass; one not presented' } }, 'Verified count', operationId)
}

test('staff handover records only physically received equipment and leaves the remainder outstanding', async () => {
    const record = { id: requestId, reference: 'REQ-1', updatedAt: version,
        items: [{ id: lineId, unit: 'pcs' }], activity: { fulfillments: [{ request_item_id: lineId, is_returnable: true, qty_outstanding: 300 }] } }

    const values = { [lineId]: { good: '1', damaged: '1', notes: 'One cracked' } }

    const operation = handoverIntent(record, values, '', operationId)

    assert.deepEqual(operation.payload.items, [{ requestItemId: lineId, good: 100, damaged: 100, notes: 'One cracked' }])

    assert.equal(operation.payload.expectedUpdatedAt, version)

    assert.throws(() => handoverIntent(record, { [lineId]: { good: '4', damaged: '0' } }, ''), /exceed/)

    assert.throws(() => handoverIntent(record, { [lineId]: { good: '0', damaged: '0' } }, ''), /at least one/)

    assert.throws(() => handoverIntent(record, {}, ''), /whole-number equipment count/)

    assert.throws(() => measuredQuantity('1.5', 'pcs'), /whole-number equipment count/)

    assert.equal(measuredQuantity('1.25', 'mL'), 125)

    await sendReturnOperation(operation, { getAccessToken: async () => 'staff-token', fetchImpl: async (url, options) => {
        assert.equal(url, `/api/admin/bookings/${requestId}/returns`)

        assert.deepEqual(JSON.parse(options.body), operation.payload)

        return Response.json({ ok: true, result: { requestId, returnId: reportId, inspectionId: reportId, operationId,
            updatedAt: version, status: 'inspected', bookingStatus: 'claimed', replayed: false } })
    } })
})

test('inspection requires measured zeroes, exact reported totals, whole pieces and exception notes', () => {
    assert.equal(intent().payload.items[0].good, 100)
    assert.equal(intent().payload.expectedUpdatedAt, version)

    // Blank is not the same as a staff-confirmed zero.
    for (const quantities of [
        { good: '', damaged: '0', notReceived: '3', notes: 'Not presented' },
        { good: '1.5', damaged: '0', notReceived: '1.5', notes: 'Wrong precision' },
        { good: '1', damaged: '0', notReceived: '1', notes: 'Wrong sum' },
        { good: '1', damaged: '1', notReceived: '1', notes: '' },
    ]) assert.throws(() => inspectionIntent(report, { [lineId]: quantities }, 'Count'))
})

test('saved inspection payload/version/key survive reload and remain scoped to their account', () => {
    const saved = storage()

    const operation = intent()

    const key = saveReturnOperation('staff-A', operation, saved)

    assert.deepEqual(readReturnOperations('staff-A', saved)[0].intent, operation)
    assert.deepEqual(readReturnOperations('staff-B', saved), [])
    assert.throws(() => clearReturnOperation('staff-B', key, saved))

    // Corruption blocks another save rather than silently dropping an uncertain outcome.
    saved.setItem(key, 'broken')
    assert.equal(readReturnOperations('staff-A', saved)[0].intent, null)
})

test('network/401/invalid receipts keep outcomes uncertain and known conflicts are definitive', async () => {
    const operation = intent()

    const send = (fetchImpl) => sendReturnOperation(operation, { getAccessToken: async () => 'staff-token', fetchImpl })

    await assert.rejects(send(async () => { throw new Error('Socket reset') }), /may already be saved/)
    await assert.rejects(send(async () => Response.json({}, { status: 401 })), { code: 'UNAUTHENTICATED' })
    await assert.rejects(send(async () => Response.json({ ok: true, result: { operationId: 'wrong' } })), /could not be confirmed/)
    await assert.rejects(send(async () => Response.json({ error: { code: 'LIFECYCLE_STALE', message: 'Refresh' } }, { status: 409 })), { definitive: true })
    await assert.rejects(send(async () => Response.json({ error: { code: 'LIFECYCLE_STALE' } }, { status: 503 })), { definitive: false })

    let payload

    const receipt = { ok: true, result: { requestId, returnId: reportId, operationId, updatedAt: version, status: 'inspected', bookingStatus: 'claimed', replayed: true } }

    await send(async (_url, options) => { payload = JSON.parse(options.body); return Response.json(receipt) })

    assert.deepEqual(payload, operation.payload)
})

test('chemical usage uses actual issue and preserves hundredths without reconciling a saved line twice', () => {
    const record = { id: requestId, reference: 'REQ-1', updatedAt: version,
        items: [{ id: lineId, type: 'chemical', unit: 'mL' }], activity: { fulfillments: [{ request_item_id: lineId, qty_issued: 10025 }], chemicalUsages: [] } }

    const operation = chemicalIntent(record, { [lineId]: { used: '80.25', discarded: '20' } }, 'Measured usage', operationId)

    assert.deepEqual(operation.payload.items[0], { requestItemId: lineId, used: 8025, discarded: 2000, notes: 'Measured usage' })
    assert.throws(() => chemicalIntent(record, { [lineId]: { used: '80', discarded: '20' } }, ''))

    record.activity.chemicalUsages.push({ request_item_id: lineId, revision: { used: 8025, discarded: 2000 } })
    assert.throws(() => chemicalIntent(record, {}, ''), /no unreconciled/)
})
