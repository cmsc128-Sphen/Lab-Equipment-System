import test from 'node:test'

import assert from 'node:assert/strict'

import { createAdminBookingClient } from './adminBookings.js'

import { createPickupIntent, savePickupAttempt, readPickupAttempts, clearPickupAttempt } from './pickupDraft.js'

const booking = {
    id: '11111111-1111-4111-8111-111111111111',
    requestNumber: 'REQ-PICKUP',
    updatedAt: '2026-12-03T00:00:00.123456+00:00',
    items: [
        { id: '22222222-2222-4222-8222-222222222222', allocated: 2, unit: 'pcs' },
        { id: '33333333-3333-4333-8333-333333333333', allocated: 0, unit: 'pcs' },
    ],
}

function storageFixture() {
    const entries = new Map()

    return {
        get length() { return entries.size },
        key(index) { return [...entries.keys()][index] ?? null },
        getItem(key) { return entries.get(key) ?? null },
        setItem(key, value) { entries.set(key, value) },
        removeItem(key) { entries.delete(key) },
    }
}

test('pickup omits unapproved lines but retains explicit zero for an approved line not handed over', () => {
    const mixed = { ...booking, items: [...booking.items, { id: '44444444-4444-4444-8444-444444444444', allocated: 1, unit: 'pcs' }] }

    const intent = createPickupIntent(mixed, { [booking.items[0].id]: 2, [mixed.items[2].id]: 0 }, 'One allocated unit not collected')

    assert.deepEqual(intent.items, [
        { requestItemId: booking.items[0].id, quantity: 200 },
        { requestItemId: mixed.items[2].id, quantity: 0 },
    ])

    assert.throws(() => createPickupIntent(mixed, { [booking.items[0].id]: 2, [mixed.items[2].id]: 0 }, ''), /Enter notes/)

    assert.throws(() => createPickupIntent(booking, { [booking.items[0].id]: 0 }, 'None collected'), /at least one/)

    assert.throws(() => createPickupIntent(booking, { [booking.items[0].id]: 1.5 }, 'Fractional piece'), /whole pieces/)
})

test('pickup recovery preserves exact account-scoped intent and cannot overwrite an existing operation', () => {
    const storage = storageFixture()

    const intent = createPickupIntent(booking, { [booking.items[0].id]: 1 }, 'Reduced handover')

    savePickupAttempt('staff-a', intent, storage)

    assert.deepEqual(readPickupAttempts('staff-a', storage)[0].intent, intent)

    assert.deepEqual(readPickupAttempts('staff-b', storage), [])

    assert.throws(() => savePickupAttempt('staff-a', { ...intent, notes: 'Different intent' }, storage), /different saved details/)

    // Two tabs may race, but their separate operation records must not replace each other.
    const other = createPickupIntent(booking, { [booking.items[0].id]: 2 }, 'Another tab')

    savePickupAttempt('staff-a', other, storage)

    assert.equal(readPickupAttempts('staff-a', storage).length, 2)

    clearPickupAttempt('staff-b', intent.operationId, storage)

    assert.equal(readPickupAttempts('staff-a', storage).length, 2)

    clearPickupAttempt('staff-a', intent.operationId, storage)

    assert.deepEqual(readPickupAttempts('staff-a', storage)[0].intent, other)
})

test('corrupt pickup storage is visible and blocked storage prevents saving a recoverable intent', () => {
    const storage = storageFixture()

    const intent = createPickupIntent(booking, { [booking.items[0].id]: 2 }, '')

    savePickupAttempt('staff-a', intent, storage)

    storage.setItem(storage.key(0), '{broken')

    assert.equal(readPickupAttempts('staff-a', storage)[0].intent, null)

    assert.throws(() => savePickupAttempt('staff-a', intent, {
        getItem: () => null,
        setItem() { throw new Error('Storage blocked') },
    }), /Storage blocked/)
})

test('lost pickup responses and expired-session checks replay the saved key, version and quantities', async () => {
    const intent = createPickupIntent(booking, { [booking.items[0].id]: 1 }, 'Reduced handover')

    const attempts = []

    const client = createAdminBookingClient({
        getAccessToken: async () => 'staff-token',
        fetchImpl: async (_url, options) => {
            attempts.push(JSON.parse(options.body))

            if (attempts.length === 1) throw new TypeError('Controlled response loss')

            if (attempts.length === 2) return Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 })

            return Response.json({ ok: true, result: {
                requestId: intent.requestId, operationId: intent.operationId, reference: intent.requestReference,
                status: 'claimed', updatedAt: '2026-12-03T00:01:00Z', replayed: true,
            } })
        },
    })

    await assert.rejects(client.pickup(intent), { code: 'PICKUP_UNCERTAIN' })

    await assert.rejects(client.pickup(intent), { code: 'SESSION_EXPIRED' })

    const result = await client.pickup(intent)

    assert.equal(result.status, 'Claimed')

    assert.equal(result.replayed, true)

    assert.deepEqual(attempts, Array(3).fill({
        operationId: intent.operationId, expectedUpdatedAt: intent.expectedUpdatedAt, items: intent.items, notes: intent.notes,
    }))
})

test('a pickup receipt for a different operation cannot clear the unresolved intent', async () => {
    const intent = createPickupIntent(booking, { [booking.items[0].id]: 2 }, '')

    const client = createAdminBookingClient({
        getAccessToken: async () => 'staff-token',
        fetchImpl: async () => Response.json({ ok: true, result: {
            requestId: intent.requestId, operationId: crypto.randomUUID(), reference: intent.requestReference,
            status: 'claimed', updatedAt: '2026-12-03T00:01:00Z', replayed: true,
        } }),
    })

    await assert.rejects(client.pickup(intent), { code: 'PICKUP_UNCERTAIN' })
})
