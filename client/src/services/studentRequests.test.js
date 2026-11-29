import assert from 'node:assert/strict'
import test from 'node:test'

import { createStudentRequestClient, formatStudentDate, summarizeItems } from './studentRequests.js'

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

test('student request client maps owned detail quantities and surfaces safe API errors', async () => {
  const detail = {
    ...requestRow,
    items: [{
      id: 'line-1',
      item_name: 'Beaker',
      unit: 'pcs',
      quantity_scale: 100,
      qty_requested: 200,
      qty_approved: 100,
      aid_remark: null,
    }],
  }
  const client = clientWith(async () => Response.json({ request: detail }))

  assert.deepEqual((await client.loadDetail('request-1')).items, [{
    id: 'line-1', name: 'Beaker', unit: 'pcs', requested: 2, approved: 1, remark: '',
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
