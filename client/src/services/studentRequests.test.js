import assert from 'node:assert/strict'
import test from 'node:test'

import { createStudentRequestClient, formatHistoryQuantity, formatStudentDate, summarizeItems } from './studentRequests.js'

const requestRow = {
  id: 'request-1',
  request_no: 'REQ-2026-0148',
  subject: 'Chemistry 16',
  purpose: 'Laboratory activity',
  borrow_date: '2026-11-23',
  return_date: '2026-11-25',
  created_at: '2026-11-20T08:00:00Z',
  status: 'pending',
  staff_notes: '',
  denial_reason: null,
}

function clientWith(fetchImpl) {
  return createStudentRequestClient({ getAccessToken: async () => 'session-token', fetchImpl })
}

test('request activity uses the grouped endpoint and retains item quantities and lifecycle balances', async () => {
  let called

  const saved = {
    ...requestRow, status: 'claimed', updated_at: '2026-12-03T00:00:00.123456Z',
    items: [{ id: 'line', item_name: 'Beaker', item_type: 'equipment', unit: 'pcs', quantity_scale: 100, qty_requested: 300, qty_approved: 300 }],
    activity: {
      fulfillments: [{ request_item_id: 'line', is_returnable: true, qty_issued: 300, qty_returned_good: 100, qty_returned_damaged: 100, qty_loss_resolved: 0, qty_outstanding: 100 }],
      chemicalUsages: [], inspections: [], latestInspectionAt: null, latestReturnAt: null, historyTruncated: false,
    },
  }

  const client = clientWith(async (url) => {
    called = url

    return Response.json({ requests: [saved], total: 1, page: 1, limit: 4 })
  })

  const result = await client.loadActivityPage({ search: 'Beaker', dateRange: 'all' })

  assert.match(called, /^\/api\/bookings\/activity\?/)
  assert.equal(result.requests[0].items[0].requested, 3)
  assert.equal(result.requests[0].items[0].type, 'equipment')
  assert.equal(result.requests[0].activity.fulfillments[0].qty_outstanding, 100)

  // A malformed saved balance must produce an error rather than a fabricated zero.
  saved.activity.fulfillments[0].qty_outstanding = 200

  await assert.rejects(client.loadActivityPage(), /invalid fulfillment balances/)
})

test('student request client loads own paged records with the current access token', async () => {
  let called
  const client = clientWith(async (url, options) => {
    called = { url, options }
    return Response.json({ requests: [requestRow], total: 21, page: 2, limit: 20 })
  })

  const result = await client.loadPage(2)

  assert.equal(called.url, '/api/bookings?page=2')
  assert.equal(called.options.headers.Authorization, 'Bearer session-token')
  assert.equal(called.options.cache, 'no-store')
  assert.equal(result.requests[0].reference, 'REQ-2026-0148')
  assert.equal(result.requests[0].status, 'Pending')
  assert.equal(result.total, 21)
})

test('student history client maps item-level records and sends server-side filters', async () => {
  let called
  const client = clientWith(async (url, options) => {
    called = { url: new URL(url, 'http://localhost'), options }
    return Response.json({
      records: [{
        item: {
          id: 'line-1',
          item_name: 'Beaker, 250 mL',
          unit: 'pcs',
          quantity_scale: 100,
          qty_requested: 200,
          qty_approved: 100,
          aid_remark: null,
          created_at: '2026-11-20T08:00:00Z',
        },
        request: requestRow,
      }],
      total: 9,
      page: 2,
      limit: 4,
    })
  })

  const result = await client.loadHistory({
    page: 2,
    limit: 4,
    status: 'pending',
    dateRange: 'all',
    search: 'Beaker',
  })

  assert.equal(called.url.pathname, '/api/bookings/history')
  assert.equal(called.url.searchParams.get('page'), '2')
  assert.equal(called.url.searchParams.get('limit'), '4')
  assert.equal(called.url.searchParams.get('status'), 'pending')
  assert.equal(called.url.searchParams.get('dateRange'), 'all')
  assert.equal(called.url.searchParams.get('search'), 'Beaker')
  assert.equal(called.options.cache, 'no-store')
  assert.deepEqual(result.records[0], {
    id: 'line-1',
    itemId: undefined,
    quantity: 200,
    name: 'Beaker, 250 mL',
    unit: 'pcs',
    requested: 2,
    approved: 1,
    remark: '',
    request: {
      id: requestRow.id,
      reference: requestRow.request_no,
      subject: requestRow.subject,
      purpose: requestRow.purpose,
      borrowDate: requestRow.borrow_date,
      returnDate: requestRow.return_date,
      createdAt: requestRow.created_at,
      updatedAt: undefined,
      statusKey: requestRow.status,
      status: 'Pending',
      staffNotes: '',
      denialReason: '',
      pickupInstructions: '',
      cancellation: null,
    },
  })
  assert.equal(result.total, 9)
})

test('student history client rejects invalid filters before making a request', async () => {
  let calls = 0
  const client = clientWith(async () => {
    calls += 1
    return Response.json({})
  })

  await assert.rejects(client.loadHistory({ page: 0 }), /filters are invalid/)
  await assert.rejects(client.loadHistory({ limit: 101 }), /filters are invalid/)
  await assert.rejects(client.loadHistory({ status: 'made-up' }), /filters are invalid/)
  await assert.rejects(client.loadHistory({ dateRange: 'next-year' }), /filters are invalid/)
  assert.equal(calls, 0)
})

test('student request client maps owned detail quantities and surfaces safe API errors', async () => {
  const detail = {
    ...requestRow,
    updated_at: '2026-11-20T08:00:00.123456Z',
    items: [{
      id: 'line-1',
      item_id: 'beaker-1',
      item_name: 'Beaker',
      unit: 'pcs',
      quantity_scale: 100,
      qty_requested: 200,
      qty_approved: 100,
      aid_remark: null,
    }],
  }
  const client = clientWith(async () => Response.json({ request: detail }))

  const saved = await client.loadDetail('request-1')
  assert.equal(saved.updatedAt, detail.updated_at)
  assert.deepEqual(saved.items, [{
    id: 'line-1', itemId: 'beaker-1', quantity: 200, name: 'Beaker', unit: 'pcs', requested: 2, approved: 1, remark: '',
  }])

  const failed = clientWith(async () => Response.json(
    { error: { message: 'Request not found.' } },
    { status: 404 },
  ))
  await assert.rejects(failed.loadDetail('request-1'), /Request not found/)
})

test('student dashboard summary validates its totals and utility labels remain stable', async () => {
  const client = clientWith(async () => Response.json({
    pendingRequests: 3,
    readyRequests: 1,
    borrowedItems: 2,
    overdueItems: 1,
  }))

  assert.deepEqual(await client.loadSummary(), {
    pendingRequests: 3, readyRequests: 1, borrowedItems: 2, overdueItems: 1,
  })
  assert.equal(summarizeItems([{ name: 'Beaker' }, { name: 'Flask' }, { name: 'Test tube' }]), 'Beaker + 2 more')
  assert.equal(formatStudentDate('2026-11-23'), '23 Nov 2026')
})

test('history quantities distinguish requested amounts from saved zero and partial allocations', () => {
  const record = { requested: 6, approved: 0, unit: 'pcs', request: { statusKey: 'approved' } }

  // A zero approved quantity must never fall back to the six requested pieces.
  assert.equal(formatHistoryQuantity(record), 'Not allocated')

  assert.equal(formatHistoryQuantity({ ...record, approved: 2 }), '2 pcs')

  assert.equal(formatHistoryQuantity({ ...record, approved: 1 }), '1 pc')

  assert.equal(formatHistoryQuantity({ ...record, request: { statusKey: 'pending' } }), '6 pcs')

  assert.equal(formatHistoryQuantity({ ...record, request: { statusKey: 'denied' } }), '6 pcs')

  assert.equal(formatHistoryQuantity({ ...record, approved: 125.5, unit: 'mL', request: { statusKey: 'ready' } }), '125.5 mL')
})

test('receipt reads preserve pickup instructions and reject a mismatched request or malformed instructions', async () => {
  const detail = { ...requestRow, updated_at: requestRow.created_at, status: 'ready', pickup_instructions: 'Collect from lab staff.', items: [] }

  const client = clientWith(async () => Response.json({ request: detail }))

  assert.equal((await client.loadDetail(requestRow.id)).pickupInstructions, 'Collect from lab staff.')

  for (const request of [{ ...detail, id: 'another-request' }, { ...detail, pickup_instructions: {} }, { ...detail, updated_at: undefined }]) {
    await assert.rejects(clientWith(async () => Response.json({ request })).loadDetail(requestRow.id), /invalid request details/)
  }
})

test('receipt errors distinguish expired sessions from unavailable or other-owner requests', async () => {
  const expired = clientWith(async () => new Response('', { status: 401 }))

  await assert.rejects(expired.loadDetail(requestRow.id), { code: 'UNAUTHENTICATED' })

  const missing = clientWith(async () => Response.json({ error: { message: 'Private owner details' } }, { status: 404 }))

  await assert.rejects(missing.loadDetail(requestRow.id), { code: 'BOOKING_NOT_FOUND', message: 'Request not found.' })
})

test('student detail maps saved cancellation attribution and tolerates older records', async () => {
  const at = '2026-11-20T08:00:00.123456Z'
  const detail = { ...requestRow, status: 'cancelled', updated_at: at, items: [] }
  const client = clientWith(async () => Response.json({ request: detail }))

  assert.equal((await client.loadDetail(requestRow.id)).cancellation, null)

  Object.assign(detail, { cancellation_kind: 'cancelled', cancelled_at: at, cancelled_by_owner: true })
  assert.deepEqual((await client.loadDetail(requestRow.id)).cancellation, {
    kind: 'cancelled', reason: '', at, byOwner: true,
  })

  Object.assign(detail, { cancellation_kind: 'expired', cancellation_reason: 'Unclaimed', cancelled_by_owner: false })
  assert.deepEqual((await client.loadDetail(requestRow.id)).cancellation, {
    kind: 'expired', reason: 'Unclaimed', at, byOwner: false,
  })
})

test('student cancellation posts the loaded version and reason with the current token', async () => {
  const input = { expectedUpdatedAt: '2026-11-20T08:00:00.123456Z', reason: 'Plans changed' }
  const result = { id: requestRow.id, status: 'Cancelled', kind: 'cancelled', released: 0 }
  const calls = []
  const client = clientWith(async (url, options) => {
    calls.push({ url, options })
    return Response.json(result)
  })

  assert.deepEqual(await client.cancel(requestRow.id, input), result)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/bookings/request-1/cancel')
  assert.equal(calls[0].options.method, 'POST')
  assert.equal(calls[0].options.headers.Authorization, 'Bearer session-token')
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0].options.body), input)
})

test('student cancellation keeps API errors and requires refresh after an uncertain response', async () => {
  const cancel = (client) => client.cancel(requestRow.id, { expectedUpdatedAt: requestRow.created_at, reason: '' })
  const conflict = { code: 'BOOKING_NOT_CANCELLABLE', message: 'This request can no longer be cancelled.' }
  await assert.rejects(cancel(clientWith(async () => Response.json({ error: conflict }, { status: 409 }))), conflict)

  for (const fetchImpl of [
    async () => { throw new Error('Private network detail') },
    async () => new Response('not JSON', { status: 200 }),
    async () => Response.json({ error: { message: 'Private provider text' } }, { status: 503 }),
  ]) {
    await assert.rejects(cancel(clientWith(fetchImpl)), {
      code: 'CANCEL_UNAVAILABLE',
      message: "We couldn't confirm the cancellation. Refresh to see the current status before trying again.",
    })
  }
})
