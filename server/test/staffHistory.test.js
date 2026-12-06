const test = require('node:test');

const assert = require('node:assert/strict');

const express = require('express');

const { createClient } = require('@supabase/supabase-js');

const { createBookingsRouter } = require('../bookings');

const requestId = '11111111-1111-4111-8111-111111111111';

const reportId = '22222222-2222-4222-8222-222222222222';

const lineId = '33333333-3333-4333-8333-333333333333';

const firstInspection = '44444444-4444-4444-8444-444444444444';

const secondInspection = '55555555-5555-4555-8555-555555555555';

const actorId = '66666666-6666-4666-8666-666666666666';

async function fixture(context, { role = 'admin', failure = '', incomplete = false, missing = false } = {}) {
    const queries = [];

    const supabase = createClient('https://history-test.supabase.co', 'test-key', { auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: async (input, init) => {
            const url = new URL(input);

            queries.push(url);

            const table = url.pathname.split('/').at(-1);

            if (failure === table) return Response.json({ message: 'Private database details' }, { status: 500 });

            let rows = [];

            if (table === 'requests' && !missing) rows = [{ id: requestId, request_no: 'REQ-1', requester_id: 'student', status: 'closed',
                requester_snapshot: { name: 'Student', id_number: 'TEST-1' }, created_at: '2026-12-01T00:00:00Z' }];
            if (table === 'request_items') rows = [{ id: lineId, request_id: requestId, item_name: 'Beaker', item_type: 'equipment', unit: 'pcs', quantity_scale: 100, qty_requested: 300, qty_approved: 300 }];
            if (table === 'request_fulfillments') rows = [{ request_item_id: lineId, is_returnable: true, qty_issued: 300,
                qty_returned_good: 200, qty_returned_damaged: 100, qty_loss_resolved: 0, qty_outstanding: 0, issued_at: '2026-12-03T01:00:00Z', issued_by: actorId }];
            if (table === 'return_inspections') rows = [
                { id: secondInspection, created_at: '2026-12-04T07:00:00Z', inspected_by: actorId, return_request: { return_no: 'RET-2', request_id: requestId },
                    items: [{ return_item_id: secondInspection, unit: 'pcs', qty_good: 100, qty_damaged: 0, qty_not_received: 0 }] },
                { id: firstInspection, created_at: '2026-12-04T06:00:00Z', inspected_by: actorId, return_request: { return_no: 'RET-1', request_id: requestId },
                    items: [{ return_item_id: firstInspection, unit: 'pcs', qty_good: 100, qty_damaged: 100, qty_not_received: 0 }] },
            ];
            if (table === 'return_requests' && !missing) rows = [{ id: reportId, return_no: 'RET-1', request_id: requestId, status: 'awaiting_inspection', updated_at: '2026-12-04T00:00:00Z',
                booking: { request_no: 'REQ-1', requester_snapshot: { name: 'Student' } } }];
            if (table === 'return_requests' && !missing && url.searchParams.get('select')?.includes('inspections:')) rows = [{ id: reportId, inspections: { created_at: '2026-12-04T06:00:00Z' } }];
            if (table === 'return_request_items') rows = [{ id: secondInspection, request_item_id: lineId, unit: 'pcs', qty_reported: 100 }];
            if (table === 'profiles') rows = [{ id: actorId, first_name: 'Lab', last_name: 'Staff' }];

            // Respect the real query's limit/cutoff so incomplete history cannot accidentally pass.
            if (table === 'return_inspections' && url.searchParams.has('created_at')) rows = rows.filter((row) => row.created_at <= url.searchParams.get('created_at').slice(4));

            const total = incomplete && table === 'request_items' ? 2 : rows.length;

            rows = rows.slice(0, Number(url.searchParams.get('limit') ?? 100));

            const object = new Headers(init.headers).get('Accept') === 'application/vnd.pgrst.object+json';

            return Response.json(object ? rows[0] ?? null : rows, { headers: { 'Content-Range': `0-${Math.max(0, rows.length - 1)}/${total}` } });
        } },
    });

    const app = express();

    app.use('/api', createBookingsRouter((request, response, next) => {
        if (role === 'signed-out') return response.status(401).json({ error: { code: 'UNAUTHENTICATED' } });

        request.auth = { user: { id: actorId }, profile: { role }, supabase };

        next();
    }));

    const server = app.listen(0, '127.0.0.1');

    await new Promise((resolve) => server.once('listening', resolve));

    context.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });

    return { url: `http://127.0.0.1:${server.address().port}/api/admin`, queries };
}

test('staff records paginate parent requests, search full borrower/item/reference scope and retain all child lines', async (context) => {
    const { url, queries } = await fixture(context);

    const response = await fetch(`${url}/records?page=2&limit=4&search=Beaker&dateRange=all`);

    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.total, 1);
    assert.equal(body.items[0].items.length, 1);
    assert.equal(queries[0].searchParams.get('offset'), '4');
    assert.match(queries[0].searchParams.get('or'), /requester_snapshot->>name/);
    assert.match(queries[0].searchParams.get('or'), /matched_items.not.is.null/);
});

test('checkout and partial-return snapshots reconstruct earlier balances instead of copying current totals', async (context) => {
    const { url } = await fixture(context);

    const checkout = await (await fetch(`${url}/records/${requestId}?snapshot=checkout`)).json();

    assert.equal(checkout.record.activity.fulfillments[0].qty_outstanding, 300);
    assert.equal(checkout.record.activity.fulfillments[0].qty_returned_good, 0);
    assert.equal(checkout.record.status, 'claimed');

    const partial = await (await fetch(`${url}/records/${requestId}?snapshot=${firstInspection}`)).json();

    assert.equal(partial.record.activity.fulfillments[0].qty_returned_good, 100);
    assert.equal(partial.record.activity.fulfillments[0].qty_returned_damaged, 100);
    assert.equal(partial.record.activity.fulfillments[0].qty_outstanding, 100);
    assert.equal(partial.record.activity.inspections.length, 1);
    assert.equal(partial.record.snapshots.length, 2);
});

test('condition filters apply to request parents before paging without truncating their child items', async (context) => {
    const { url, queries } = await fixture(context);

    const response = await fetch(`${url}/records?condition=damaged&search=Beaker&dateRange=all`);

    assert.equal(response.status, 200);

    assert.equal(queries[0].searchParams.get('condition_lines.qty_returned_damaged'), 'gt.0');

    assert.match(queries[0].searchParams.get('select'), /condition_lines:request_fulfillments!inner\(\)/);

    assert.ok(queries.some((query) => query.pathname.endsWith('/request_items') && query.searchParams.get('request_id')));
});

test('return queue and detail include the report version, original quantities and booking context', async (context) => {
    const { url, queries } = await fixture(context);

    const queue = await (await fetch(`${url}/returns?search=Student`)).json();
    assert.equal(queue.items[0].return_no, 'RET-1');
    assert.equal(queries[0].searchParams.get('status'), 'eq.awaiting_inspection');
    assert.match(queries[0].searchParams.get('matched_booking.or'), /requester_snapshot->>name/);
    assert.match(queries[0].searchParams.get('or'), /matched_booking.not.is.null/);

    const detail = await (await fetch(`${url}/returns/${reportId}`)).json();
    assert.equal(detail.report.items[0].qty_reported, 100);
    assert.equal(detail.report.updated_at, '2026-12-04T00:00:00Z');
    assert.equal(detail.record.actors[0].first_name, 'Lab');
});

test('student and signed-out callers cannot access records, snapshots or return reads', async (context) => {
    for (const role of ['student', 'signed-out']) {
        const { url, queries } = await fixture(context, { role });

        for (const path of ['/records', `/records/${requestId}`, '/returns', `/returns/${reportId}`]) {
            assert.equal((await fetch(url + path)).status, role === 'student' ? 403 : 401);
        }

        assert.equal(queries.length, 0);
    }
});

test('history rejects invalid input and fails closed on missing, incomplete or failed related reads', async (context) => {
    const { url, queries } = await fixture(context);

    for (const query of ['limit=21', 'page=0', 'status=overdue', 'search[other]=x']) assert.equal((await fetch(`${url}/records?${query}`)).status, 400);

    assert.equal(queries.length, 0);

    const absent = await fixture(context, { missing: true });
    assert.equal((await fetch(`${absent.url}/records/${requestId}`)).status, 404);
    assert.equal((await fetch(`${absent.url}/returns/${reportId}`)).status, 404);

    for (const options of [{ failure: 'return_inspections' }, { incomplete: true }]) {
        const broken = await fixture(context, options);

        const response = await fetch(`${broken.url}/records`);

        assert.equal(response.status, 503);
        assert.equal(JSON.stringify(await response.json()).includes('Private database'), false);
    }
});
