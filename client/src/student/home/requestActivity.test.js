import test from 'node:test'

import assert from 'node:assert/strict'

import { activityStatus, returnSummary } from './requestActivity.js'

const booking = {
    statusKey: 'claimed', status: 'Borrowed', returnDate: '2026-12-04', items: [{ id: 'equipment', name: 'Beaker', unit: 'pcs' }],
    activity: { fulfillments: [{ request_item_id: 'equipment', is_returnable: true, qty_issued: 300,
        qty_returned_good: 100, qty_returned_damaged: 100, qty_outstanding: 100, qty_loss_resolved: 0 }], chemicalUsages: [] },
}

test('partial and awaiting-inspection balances remain overdue until staff verify physical receipt', () => {
    assert.deepEqual(activityStatus(booking, '2026-12-05'), { key: 'overdue', label: 'Overdue' })
    assert.equal(activityStatus({ ...booking, statusKey: 'return_pending' }, '2026-12-05').label, 'Overdue')
    assert.equal(activityStatus({ ...booking, statusKey: 'return_pending' }, '2026-12-04').label, 'Awaiting inspection')
    assert.deepEqual(returnSummary(booking), ['Partially returned', 'Beaker: 1 pc outstanding'])
})

test('a closed loss or consumables-only booking is completed without claiming physical return', () => {
    const closed = { ...booking, statusKey: 'closed' }

    const line = { ...booking.activity.fulfillments[0], qty_outstanding: 0, qty_loss_resolved: 100 }

    assert.equal(activityStatus({ ...closed, activity: { ...closed.activity, fulfillments: [line] } }).label, 'Completed')
    assert.equal(activityStatus({ ...closed, activity: { ...closed.activity, fulfillments: [] } }).label, 'Completed')
    assert.equal(activityStatus({ ...closed, activity: { ...closed.activity, fulfillments: [{ ...line, qty_loss_resolved: 0 }] } }).label, 'Returned')
})
