import test from 'node:test'

import assert from 'node:assert/strict'

import { createAdminBookingClient, toAdminBooking } from './adminBookings.js'

import { createPickupIntent } from './pickupDraft.js'

function bookingRow(id = 'request-one') {
    return {
        id, request_no: 'REQ-2026-1', status: 'pending', updated_at: '2026-11-20T10:00:00.123456+00:00',
        created_at: '2026-11-20T10:00:00Z', borrow_date: '2026-11-22', return_date: '2026-11-22',
        requester_snapshot: { name: 'Demo Student', id_number: 'MOCK-001', email: 'demo@example.invalid', requester_type: 'undergraduate' },
        subject: 'Chemistry', purpose: 'Experiment', staff_notes: '', denial_reason: null,
        lines: [{ id: 'line-one', item_name: 'Ethanol', unit: 'mL', quantity_scale: 100, qty_requested: 15050, qty_approved: 0,
            item: { available: 240025, is_active: true, category: { name: 'Chemicals', is_active: true } } }],
    }
}

function json(body, status = 200) {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

test('database hundredths become human quantities and reviewed allocations survive reload', () => {
    // Pending requests start with the available requested quantity; reviewed requests use saved allocation.
    const row = bookingRow()

    assert.equal(toAdminBooking(row).items[0].requested, 150.5)

    assert.equal(toAdminBooking(row).items[0].stock, 2400.25)

    assert.equal(toAdminBooking({ ...row, status: 'approved', lines: [{ ...row.lines[0], qty_approved: 10025 }] }).items[0].allocated, 100.25)

    row.lines[0].item.is_active = false

    assert.equal(toAdminBooking(row).items[0].allocated, 0)
})

test('queue page loads with user token, filters, and sort params', async () => {
    const calls = []

    const client = createAdminBookingClient({
        getAccessToken: async () => 'user-session',
        fetchImpl: async (url, options) => {
            calls.push({ url, options })
            const parsed = new URL(url, 'http://local')
            const page = Number(parsed.searchParams.get('page'))

            return json({
                bookings: [bookingRow(`request-${page}`)],
                total: 25,
                page,
                limit: 20,
                truncated: page === 1,
                sortBy: parsed.searchParams.get('sortBy'),
                sortDir: parsed.searchParams.get('sortDir'),
            })
        },
    })

    const result = await client.load({ page: 2, status: 'pending', search: 'REQ-1', sortBy: 'borrow_date', sortDir: 'asc' })

    assert.equal(result.bookings.length, 1)
    assert.equal(result.total, 25)
    assert.equal(result.page, 2)
    assert.equal(calls.length, 1)
    assert.match(calls[0].url, /status=pending/)
    assert.match(calls[0].url, /search=REQ-1/)
    assert.match(calls[0].url, /sortBy=borrow_date/)
    assert.match(calls[0].url, /sortDir=asc/)
    assert.equal(calls[0].options.headers.Authorization, 'Bearer user-session')
})

test('loadDetail fetches a single booking and upstream errors reject cleanly', async () => {
    const client = createAdminBookingClient({
        getAccessToken: async () => 'session',
        fetchImpl: async () => json({ booking: bookingRow('detail-1') }),
    })

    const detail = await client.loadDetail('detail-1')
    assert.equal(detail.id, 'detail-1')

    const forbidden = createAdminBookingClient({ getAccessToken: async () => 'session', fetchImpl: async () => json({ error: { message: 'Staff only' } }, 403) })

    await assert.rejects(forbidden.load(), /Staff only/)
})

test('decision writes preserve the version and scale chemical allocations exactly once', async () => {
    let payload

    const client = createAdminBookingClient({
        getAccessToken: async () => 'session',
        fetchImpl: async (_url, options) => {
            payload = JSON.parse(options.body)

            return new Response(null, { status: 204 })
        },
    })

    const booking = toAdminBooking(bookingRow())

    booking.items[0].allocated = 150.5

    await client.decide(booking, 'approved')

    assert.equal(payload.allocations[0].quantity, 15050)

    assert.equal(payload.updatedAt, booking.updatedAt)

    booking.items[0].unit = 'pcs'

    await assert.rejects(client.decide(booking, 'approved'), /whole quantities/)
})

test('detail reads reject another request or a header without complete line items', async () => {
    const header = bookingRow('selected-request')

    delete header.lines

    for (const row of [bookingRow('another-request'), header]) {
        const client = createAdminBookingClient({
            getAccessToken: async () => 'staff-session',
            fetchImpl: async () => json({ booking: row }),
        })

        await assert.rejects(client.loadDetail('selected-request'), /invalid request/)
    }
})

test('missing sessions do not issue an unauthorized fetch', async () => {
    let calls = 0

    const client = createAdminBookingClient({ getAccessToken: async () => null, fetchImpl: async () => { calls += 1 } })

    await assert.rejects(client.load(), /Sign in again/)

    assert.equal(calls, 0)
})

test('staff booking mapping includes cancellation details when saved', () => {
    const row = bookingRow()

    assert.equal(toAdminBooking(row).cancellation, null)

    assert.deepEqual(toAdminBooking({
        ...row, status: 'cancelled', cancellation_kind: 'expired',
        cancellation_reason: 'Unclaimed', cancelled_at: row.updated_at, cancelled_by_owner: false,
    }).cancellation, { kind: 'expired', reason: 'Unclaimed', at: row.updated_at, byOwner: false })

    assert.deepEqual(toAdminBooking({
        ...row, status: 'cancelled', cancellation_kind: 'cancelled', cancelled_at: row.updated_at, cancelled_by_owner: true,
    }).cancellation, { kind: 'cancelled', reason: '', at: row.updated_at, byOwner: true })
})

test('staff pickup posts exact hundredths, original version and a stable operation key', async () => {
    const booking = toAdminBooking({
        ...bookingRow('11111111-1111-4111-8111-111111111111'),
        status: 'ready',
        lines: [{ ...bookingRow().lines[0], id: '22222222-2222-4222-8222-222222222222', qty_approved: 15050 }],
    })

    let payload
    const client = createAdminBookingClient({
        getAccessToken: async () => 'session',
        fetchImpl: async (url, options) => {
            payload = JSON.parse(options.body)
            assert.equal(url, `/api/admin/bookings/${booking.id}/pickup`)
            return json({ ok: true, result: { requestId: booking.id, reference: booking.requestNumber, status: 'Claimed', operationId: payload.operationId, updatedAt: '2026-11-20T10:00:01Z', replayed: false } })
        },
    })

    const intent = createPickupIntent(booking, { [booking.items[0].id]: 125.5 }, 'Verified partial handover', '11111111-1111-4111-8111-111111111111')

    const result = await client.pickup(intent)

    assert.equal(result.replayed, false)
    assert.deepEqual(payload.items, [{ requestItemId: booking.items[0].id, quantity: 12550 }])
    assert.equal(payload.expectedUpdatedAt, booking.updatedAt)
    assert.equal(payload.notes, 'Verified partial handover')

    assert.throws(() => createPickupIntent(booking, { [booking.items[0].id]: 200 }, 'Too much'), /less than the allocation/)
})

test('staff cancellation posts the action, loaded version and reason with the current token', async () => {
    const booking = toAdminBooking(bookingRow())

    const result = { id: booking.id, status: 'Cancelled', kind: 'expired', released: 1 }

    const calls = []

    const client = createAdminBookingClient({
        getAccessToken: async () => 'session',
        fetchImpl: async (url, options) => {
            calls.push({ url, options })

            return json(result)
        },
    })

    assert.deepEqual(await client.cancel(booking, 'expire', 'Pickup date passed'), result)

    assert.equal(calls.length, 1)

    assert.equal(calls[0].url, '/api/admin/bookings/request-one/cancel')

    assert.equal(calls[0].options.method, 'POST')

    assert.equal(calls[0].options.headers.Authorization, 'Bearer session')

    assert.deepEqual(JSON.parse(calls[0].options.body), {
        action: 'expire', expectedUpdatedAt: booking.updatedAt, reason: 'Pickup date passed',
    })
})

test('staff cancellation keeps API errors and requires refresh after an uncertain response', async () => {
    const booking = toAdminBooking(bookingRow())

    function cancel(fetchImpl) {
        const client = createAdminBookingClient({ getAccessToken: async () => 'session', fetchImpl })

        return client.cancel(booking, 'cancel', 'Plans changed')
    }

    const conflict = { code: 'BOOKING_CONFLICT', message: 'This request changed after you opened it. Refresh, then try again.' }

    await assert.rejects(cancel(async () => json({ error: conflict }, 409)), conflict)

    for (const fetchImpl of [
        async () => { throw new Error('Private network detail') },
        async () => new Response('not JSON', { status: 200 }),
        async () => json({ error: { message: 'Private provider text' } }, 503),
    ]) {
        await assert.rejects(cancel(fetchImpl), {
            code: 'CANCEL_UNAVAILABLE',
            message: "We couldn't confirm the cancellation. Refresh to see the current status before trying again.",
        })
    }
})
