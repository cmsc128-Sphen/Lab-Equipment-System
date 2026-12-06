const test = require('node:test');

const assert = require('node:assert/strict');

const express = require('express');

const { createClient } = require('@supabase/supabase-js');

const { createBookingsRouter } = require('../bookings');

const bookingId = '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc';

const lineId = 'a6b340cc-ccb0-4140-a6f3-387f8c38af3a';

const studentId = '51fd07ae-162c-4345-81ea-7fdbcf0c87c3';

const revisionResult = {
    id: bookingId, reference: 'REQ-2026-7', status: 'pending',
    updatedAt: '2026-11-20T10:00:00.123457+00:00', revision: 1, replayed: false,
};

const cancellationVersion = '2026-11-20T10:00:00.123456+00:00';

const cancellationResult = {
    id: bookingId, reference: 'REQ-2026-7', status: 'cancelled', kind: 'cancelled',
    updatedAt: '2026-11-20T10:00:00.123457+00:00', released: 0,
};

async function fixture(context, options = {}) {
    const queries = [];

    const supabase = createClient('https://booking-test.supabase.co', 'publishable-test', {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
            headers: { Authorization: 'Bearer staff-session' },
            fetch: async (input, init) => {
                const url = new URL(input);

                queries.push({ url, init });

                if (url.pathname.endsWith('/rpc/submit_booking')) {
                    return options.submitError
                        ? new Response(JSON.stringify({ message: options.submitError, code: 'P0001' }), { status: 400 })
                        : new Response(JSON.stringify(options.submitResult ?? { id: bookingId, reference: 'REQ-2026-7', status: 'pending', createdAt: '2026-11-20T10:00:00+00:00', replayed: false }), { headers: { 'Content-Type': 'application/json' } });
                }

                if (url.pathname.endsWith('/rpc/revise_booking')) {
                    return options.reviseError
                        ? Response.json({ message: options.reviseError, code: 'P0001' }, { status: 400 })
                        : Response.json(options.reviseResult ?? revisionResult);
                }

                if (url.pathname.endsWith('/rpc/review_booking')) {
                    return options.decisionError
                        ? new Response(JSON.stringify({ message: options.decisionError, code: 'P0001' }), { status: 400 })
                        : new Response(null, { status: 204 });
                }

                if (url.pathname.endsWith('/rpc/cancel_booking')) {
                    return options.cancelError
                        ? Response.json({ message: options.cancelError, code: 'P0001' }, { status: 400 })
                        : Response.json(options.cancelResult ?? cancellationResult);
                }

                if (options.failure) return new Response(JSON.stringify({ message: 'Private provider details' }), { status: 500 });

                if (url.pathname.endsWith('/request_fulfillments')) {
                    const rows = options.fulfillments ?? [
                        { request_item_id: lineId, qty_outstanding: 100, request: { requester_id: studentId, status: 'claimed', return_date: '2020-01-01' } },
                        { request_item_id: bookingId, qty_outstanding: 100, request: { requester_id: studentId, status: 'return_pending', return_date: '2099-01-01' } },
                    ];

                    return Response.json(rows, { headers: { 'Content-Range': '0-' + (rows.length - 1) + '/' + rows.length } });
                }

                if (init.method === 'HEAD') {
                    const isRequestItem = url.pathname.endsWith('/request_items');
                    const status = url.searchParams.get(isRequestItem ? 'request.status' : 'status');
                    const overdueOnly = url.searchParams.has('request.return_date');
                    const count = isRequestItem
                        ? overdueOnly ? (options.summaryCounts?.overdueItems ?? 0) : (options.summaryCounts?.borrowedItems ?? 0)
                        : status === 'eq.pending' ? (options.summaryCounts?.pendingRequests ?? 0) : (options.summaryCounts?.readyRequests ?? 0);

                    return new Response(null, {
                        headers: { 'Content-Range': `*/${count}` },
                    });
                }

                const isHistoryQuery = url.pathname.endsWith('/request_items')
                    && url.searchParams.get('select')?.includes('request:requests!inner');
                const rows = options.empty ? [] : isHistoryQuery
                    ? (options.historyRecords ?? [])
                    : url.pathname.endsWith('/requests')
                    ? [{ id: bookingId, request_no: 'REQ-2026-1', status: options.receiptStatus ?? 'pending', ...options.cancellationFields }]
                    : [{ id: lineId, request_id: bookingId, qty_requested: 15050, item: { available: 240025 } }];

                const body = new Headers(init.headers).get('Accept') === 'application/vnd.pgrst.object+json'
                    ? (rows[0] ?? null) : rows;

                const count = isHistoryQuery
                    ? (options.historyTotal ?? rows.length)
                    : url.pathname.endsWith('/request_items') ? (options.lineCount ?? rows.length) : rows.length;

                return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json', 'Content-Range': `0-${rows.length - 1}/${count}` } });
            },
        },
    });

    const app = express();

    app.use(express.json());

    // Authentication itself has separate tests; this fixture isolates role checks and real SDK requests.
    app.use('/api', createBookingsRouter((request, _response, next) => {
        request.auth = { user: { id: studentId }, profile: { role: options.role || 'admin' }, supabase };

        next();
    }));

    const server = app.listen(0, '127.0.0.1');

    await new Promise((resolve) => server.once('listening', resolve));

    context.after(async () => {
        server.closeAllConnections();

        await new Promise((resolve) => server.close(resolve));
    });

    const api = `http://127.0.0.1:${server.address().port}/api`;

    return { api, url: `${api}/admin/bookings`, queries };
}

function decision(overrides = {}) {
    return { action: 'approved', updatedAt: '2026-11-20T10:00:00.123456+00:00',
        allocations: [{ id: lineId, quantity: 15050 }], staffNotes: '', denialReason: '', ...overrides };
}

test('student accounts cannot list bookings or save decisions', async (context) => {
    const { url, queries } = await fixture(context, { role: 'student' });

    assert.equal((await fetch(url)).status, 403);

    assert.equal((await fetch(`${url}/${bookingId}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(decision()) })).status, 403);

    assert.equal(queries.length, 0);
});

test('staff queue reads bounded pages and detail endpoint reads lines with the user session', async (context) => {
    const { url, queries } = await fixture(context, { role: 'lab_aid' });

    const listResponse = await fetch(`${url}?status=pending&sortBy=borrow_date&sortDir=asc`);
    const listBody = await listResponse.json();

    assert.equal(listResponse.status, 200);
    assert.equal(listBody.bookings.length, 1);
    assert.equal(listBody.truncated, false);
    assert.match(queries[0].url.searchParams.get('select'), /requester_snapshot/);
    assert.equal(queries[0].url.searchParams.get('status'), 'eq.pending');
    assert.equal(new Headers(queries[0].init.headers).get('Authorization'), 'Bearer staff-session');

    const detailResponse = await fetch(`${url}/${bookingId}`);
    const detailBody = await detailResponse.json();

    assert.equal(detailResponse.status, 200);
    assert.equal(detailBody.booking.lines[0].qty_requested, 15050);
    assert.match(queries[2].url.searchParams.get('request_id'), new RegExp(bookingId));
});

test('empty queues are valid and database failures expose no private provider details', async (context) => {
    const empty = await fixture(context, { empty: true });

    assert.deepEqual((await (await fetch(empty.url)).json()).bookings, []);

    const failed = await fixture(context, { failure: true });

    const response = await fetch(failed.url);

    assert.equal(response.status, 503);

    assert.doesNotMatch(await response.text(), /Private provider/);
});

test('invalid pages are rejected before database work', async (context) => {
    const { url, queries } = await fixture(context);

    assert.equal((await fetch(`${url}?page=0`)).status, 400);

    assert.equal(queries.length, 0);
});

test('invalid pages and fractional hundredths are rejected before database work', async (context) => {
    const { url, queries } = await fixture(context);

    assert.equal((await fetch(`${url}?page=0`)).status, 400);

    const response = await fetch(`${url}/${bookingId}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(decision({ allocations: [{ id: lineId, quantity: 1.5 }] })) });

    assert.equal(response.status, 400);

    assert.equal(queries.length, 0);
});

test('approval uses one RPC and preserves version, allocation, and safe conflict response', async (context) => {
    const { url, queries } = await fixture(context);

    const response = await fetch(`${url}/${bookingId}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(decision()) });

    assert.equal(response.status, 204);

    assert.equal(queries.length, 1);

    const payload = JSON.parse(queries[0].init.body);

    assert.equal(payload.p_allocations[0].quantity, 15050);

    assert.equal(payload.p_expected_updated_at, decision().updatedAt);

    const conflict = await fixture(context, { decisionError: 'BOOKING_CONFLICT' });

    const rejected = await fetch(`${conflict.url}/${bookingId}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(decision()) });

    assert.equal(rejected.status, 409);

    assert.match((await rejected.json()).error.message, /Refresh/);
});

const itemId = 'c1f6d7a2-3b4c-4d5e-8f90-123456789abc';

function submission(overrides = {}) {
    return { submissionKey: 'f0e1d2c3-b4a5-4697-8879-6a5b4c3d2e1f', subject: 'Chem 16', purpose: 'Research',
        borrowDate: '2026-11-25', returnDate: '2026-11-26', items: [{ inventoryId: itemId, quantity: 200 }], ...overrides };
}

function submit(url, body) {
    return fetch(url.replace('/admin/bookings', '/bookings'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

test('students submit through one RPC and get the saved Pending reference', async (context) => {
    const { url, queries } = await fixture(context, { role: 'student' });

    const response = await submit(url, { ...submission(), borrower: { id: 'someone-else' }, status: 'approved' });

    assert.equal(response.status, 201);

    assert.deepEqual(await response.json(), { id: bookingId, reference: 'REQ-2026-7', status: 'Pending', createdAt: '2026-11-20T10:00:00+00:00' });

    assert.equal(queries.length, 1);

    const payload = JSON.parse(queries[0].init.body);

    // Owner and status are never forwarded; the database takes them from the session.
    assert.deepEqual(Object.keys(payload).sort(), ['p_borrow_date', 'p_items', 'p_purpose', 'p_return_date', 'p_subject', 'p_submission_key']);

    assert.deepEqual(payload.p_items, [{ inventoryId: itemId, quantity: 200 }]);
});

test('a retried submission key returns the original request with 200', async (context) => {
    const { url } = await fixture(context, { role: 'student', submitResult: { id: bookingId, reference: 'REQ-2026-7', status: 'pending', createdAt: '2026-11-20T10:00:00+00:00', replayed: true } });

    const response = await submit(url, submission());

    assert.equal(response.status, 200);

    assert.equal((await response.json()).reference, 'REQ-2026-7');
});

test('staff accounts and malformed submissions are rejected before database work', async (context) => {
    const staff = await fixture(context, { role: 'admin' });

    assert.equal((await submit(staff.url, submission())).status, 403);

    assert.equal(staff.queries.length, 0);

    const { url, queries } = await fixture(context, { role: 'student' });

    for (const body of [
        submission({ submissionKey: 'not-a-uuid' }),
        submission({ items: [] }),
        submission({ items: [{ inventoryId: itemId, quantity: 1.5 }] }),
        submission({ items: [{ inventoryId: itemId, quantity: 0 }] }),
        submission({ borrowDate: '25/11/2026' }),
        submission({ borrowDate: '2026-02-30' }),
        submission({ returnDate: '2026-13-01' }),
        submission({ borrowDate: '0000-01-01' }),
        submission({ subject: 3 }),
    ]) {
        assert.equal((await submit(url, body)).status, 400, JSON.stringify(body));
    }

    assert.equal(queries.length, 0);
});

test('database validation failures return specific messages and unknown failures stay private', async (context) => {
    const stock = await fixture(context, { role: 'student', submitError: 'BOOKING_STOCK_EXCEEDED' });

    const rejected = await submit(stock.url, submission());

    assert.equal(rejected.status, 409);

    assert.match((await rejected.json()).error.message, /enough stock/);

    const unknown = await fixture(context, { role: 'student', submitError: 'duplicate key value violates private_constraint' });

    const failed = await submit(unknown.url, submission());

    assert.equal(failed.status, 503);

    assert.doesNotMatch(await failed.text(), /private_constraint/);

    const odd = await fixture(context, { role: 'student', submitResult: { reference: 'REQ-1', status: 'approved' } });

    assert.equal((await submit(odd.url, submission())).status, 503);
});

test('a replay after review returns the saved current status rather than a false save failure', async (context) => {
    const { url } = await fixture(context, { role: 'student', submitResult: {
        id: bookingId, reference: 'REQ-2026-7', status: 'approved', createdAt: '2026-11-20T10:00:00+00:00', replayed: true,
    } });

    const response = await submit(url, submission());

    assert.equal(response.status, 200);

    assert.equal((await response.json()).status, 'Approved');
});

test('a replay after staff disapproval returns the original reference and current status', async (context) => {
    const reference = 'REQ-2026-7';

    // The database returns the reviewed request for the original submission key.
    const { url } = await fixture(context, { role: 'student', submitResult: {
        id: bookingId, reference, status: 'denied', createdAt: '2026-11-20T10:00:00+00:00', replayed: true,
    } });

    const response = await submit(url, submission());

    assert.equal(response.status, 200);

    const result = await response.json();

    assert.equal(result.reference, reference);

    assert.equal(result.status, 'Disapproved');
});

test('a key reused for different content gives a conflict instead of confirming the changed draft', async (context) => {
    const { url } = await fixture(context, { role: 'student', submitError: 'BOOKING_SUBMISSION_CONFLICT' });

    const response = await submit(url, submission());

    assert.equal(response.status, 409);

    assert.equal((await response.json()).error.code, 'BOOKING_SUBMISSION_CONFLICT');
});

test('student history and receipts explicitly filter by the authenticated owner', async (context) => {
    const { url, queries } = await fixture(context, { role: 'student' });

    const studentUrl = url.replace('/admin/bookings', '/bookings');

    const response = await fetch(studentUrl);

    assert.equal(response.status, 200);

    assert.equal((await response.json()).limit, 20);

    assert.equal(queries[0].url.searchParams.get('requester_id'), `eq.${studentId}`);

    const receipt = await fetch(`${studentUrl}/${bookingId}`);

    assert.equal(receipt.status, 200);

    assert.equal((await receipt.json()).request.items[0].id, lineId);

    assert.equal(queries[1].url.searchParams.get('requester_id'), `eq.${studentId}`);

    assert.equal(queries[1].url.searchParams.get('id'), `eq.${bookingId}`);
});

test('only Ready receipts expose configured collection instructions', async (context) => {
    for (const status of ['approved', 'ready']) {
        const { url } = await fixture(context, { role: 'student', receiptStatus: status });

        const response = await fetch(`${url.replace('/admin/bookings', '/bookings')}/${bookingId}`);

        const result = await response.json();

        assert.equal(response.status, 200);

        assert.equal(result.request.pickup_instructions, status === 'ready' ? require('../pickup').getPickupInstructions() : null);
    }
});

test('student summary counts own pending and ready requests plus outstanding reusable pieces', async (context) => {
    const { url, queries } = await fixture(context, {
        role: 'student',
        summaryCounts: { pendingRequests: 3, readyRequests: 1, borrowedItems: 2, overdueItems: 1 },
    });
    const summaryUrl = url.replace('/admin/bookings', '/bookings/summary');

    const response = await fetch(summaryUrl);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        pendingRequests: 3,
        readyRequests: 1,
        borrowedItems: 2,
        overdueItems: 1,
    });
    assert.equal(queries.length, 3);
    assert.ok(queries.slice(0, 2).every(({ init }) => init.method === 'HEAD'));
    assert.ok(queries.every(({ url: queryUrl }) =>
        queryUrl.searchParams.get('requester_id') === `eq.${studentId}`
        || queryUrl.searchParams.get('request.requester_id') === `eq.${studentId}`));
    assert.equal(queries[2].url.searchParams.get('request.status'), 'in.(claimed,return_pending)');
    assert.equal(queries[2].url.searchParams.get('is_returnable'), 'eq.true');
    assert.equal(queries[2].url.searchParams.get('qty_outstanding'), 'gt.0');
});

test('student summary sums physical outstanding pieces after partial returns, not item lines', async (context) => {
    const { url } = await fixture(context, { role: 'student', fulfillments: [
        { request_item_id: lineId, qty_outstanding: 300, request: { requester_id: studentId, status: 'return_pending', return_date: '2020-01-01' } },
        { request_item_id: bookingId, qty_outstanding: 200, request: { requester_id: studentId, status: 'claimed', return_date: '2099-01-01' } },
    ] });

    const body = await (await fetch(url.replace('/admin/bookings', '/bookings/summary'))).json();

    assert.equal(body.borrowedItems, 5);

    assert.equal(body.overdueItems, 3);
});

test('student summary rejects fractional or foreign-owner fulfillment data instead of showing false totals', async (context) => {
    for (const fulfillment of [
        { request_item_id: lineId, qty_outstanding: 150, request: { requester_id: studentId, status: 'claimed', return_date: '2020-01-01' } },
        { request_item_id: lineId, qty_outstanding: 100, request: { requester_id: 'another-account', status: 'claimed', return_date: '2020-01-01' } },
    ]) {
        const { url } = await fixture(context, { role: 'student', fulfillments: [fulfillment] });

        assert.equal((await fetch(url.replace('/admin/bookings', '/bookings/summary'))).status, 503);
    }
});

test('student item history is owner-scoped and applies validated history filters before paging', async (context) => {
    const historyRecord = {
        id: lineId,
        item_name: 'Beaker, 250 mL',
        unit: 'pcs',
        quantity_scale: 100,
        qty_requested: 200,
        qty_approved: 200,
        aid_remark: null,
        created_at: '2026-11-20T08:00:00Z',
        request: {
            id: bookingId,
            request_no: 'REQ-2026-0148',
            subject: 'Chemistry 16',
            purpose: 'Laboratory activity',
            borrow_date: '2026-11-23',
            return_date: '2026-11-25',
            status: 'pending',
            staff_notes: '',
            denial_reason: null,
            created_at: '2026-11-20T08:00:00Z',
            requester_id: studentId,
        },
    };
    const { url, queries } = await fixture(context, { role: 'student', historyRecords: [historyRecord], historyTotal: 7 });

    const response = await fetch(`${url.replace('/admin/bookings', '/bookings')}/history?page=2&limit=4&status=pending&dateRange=all&search=Beaker`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.total, 7);
    assert.equal(body.page, 2);
    assert.equal(body.records[0].item.item_name, 'Beaker, 250 mL');
    assert.equal(body.records[0].request.request_no, 'REQ-2026-0148');
    assert.equal(Object.hasOwn(body.records[0].request, 'requester_id'), false);
    assert.equal(queries[0].url.searchParams.get('request.requester_id'), `eq.${studentId}`);
    assert.equal(queries[0].url.searchParams.get('request.status'), 'eq.pending');
    assert.equal(queries[0].url.searchParams.get('item_name'), 'ilike.%Beaker%');
    assert.equal(queries[0].url.searchParams.get('offset'), '4');
    assert.equal(queries[0].url.searchParams.get('limit'), '4');

    const referenceSearch = await fetch(`${url.replace('/admin/bookings', '/bookings')}/history?dateRange=all&search=REQ-2026-0148`);
    assert.equal(referenceSearch.status, 200);
    assert.equal(queries[1].url.searchParams.get('request.request_no'), 'ilike.%REQ-2026-0148%');
});

test('student item history rejects invalid filters and denies staff access', async (context) => {
    const student = await fixture(context, { role: 'student' });
    const historyUrl = `${student.url.replace('/admin/bookings', '/bookings')}/history`;

    for (const query of ['page=0', 'limit=101', 'status=unknown', 'dateRange=next-year', 'unexpected=true']) {
        assert.equal((await fetch(`${historyUrl}?${query}`)).status, 400, query);
    }

    assert.equal(student.queries.length, 0);

    const staff = await fixture(context);
    assert.equal((await fetch(`${staff.url.replace('/admin/bookings', '/bookings')}/history`)).status, 403);
    assert.equal(staff.queries.length, 0);
});

test('missing or other-owner receipts return 404 and never query their lines', async (context) => {
    const { url, queries } = await fixture(context, { role: 'student', empty: true });

    const response = await fetch(`${url.replace('/admin/bookings', '/bookings')}/${bookingId}`);

    assert.equal(response.status, 404);

    assert.equal(queries.length, 1);
});

test('student read endpoints reject invalid query filters and staff roles', async (context) => {
    const student = await fixture(context, { role: 'student' });

    const url = student.url.replace('/admin/bookings', '/bookings');

    assert.equal((await fetch(`${url}?requester_id=someone-else`)).status, 400);

    assert.equal((await fetch(`${url}/not-an-id`)).status, 400);

    assert.equal(student.queries.length, 0);

    const staff = await fixture(context);

    assert.equal((await fetch(staff.url.replace('/admin/bookings', '/bookings'))).status, 403);
    assert.equal((await fetch(staff.url.replace('/admin/bookings', '/bookings/summary'))).status, 403);

    assert.equal(staff.queries.length, 0);
});

test('student read failures stay private and incomplete receipts are never returned', async (context) => {
    // Upstream failures must not expose provider messages or look like empty successful histories.
    const failed = await fixture(context, { role: 'student', failure: true });

    const failedUrl = failed.url.replace('/admin/bookings', '/bookings');

    for (const path of [failedUrl, `${failedUrl}/${bookingId}`]) {
        const response = await fetch(path);

        assert.equal(response.status, 503);

        assert.doesNotMatch(await response.text(), /Private provider/);
    }

    // A response with fewer lines than its count is an error, not a partial borrowing slip.
    const partial = await fixture(context, { role: 'student', lineCount: 2 });

    const receipt = await fetch(`${partial.url.replace('/admin/bookings', '/bookings')}/${bookingId}`);

    assert.equal(receipt.status, 503);
});

function revision(overrides = {}) {
    return {
        operationId: studentId, expectedUpdatedAt: '2026-11-20T10:00:00.123456+00:00',
        subject: 'Revised subject', purpose: 'Research', borrowDate: '2026-11-21', returnDate: '2026-11-22',
        items: [{ inventoryId: lineId, quantity: 200, unit: 'pcs' }], ...overrides,
    };
}

function putRevision(url, body = revision(), id = bookingId) {
    return fetch(`${url.replace('/admin/bookings', '/bookings')}/${id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
}

test('student revision forwards the path ID, operation, version and stored quantities in one RPC', async (context) => {
    const { url, queries } = await fixture(context, { role: 'student' });

    const body = revision({ id: lineId });

    const response = await putRevision(url, body);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ...revisionResult, status: 'Pending' });

    assert.equal(queries.length, 1);
    assert.match(queries[0].url.pathname, /\/rpc\/revise_booking$/);
    assert.deepEqual(JSON.parse(queries[0].init.body), {
        p_request_id: bookingId,
        p_operation_id: body.operationId,
        p_expected_updated_at: body.expectedUpdatedAt,
        p_subject: body.subject,
        p_purpose: body.purpose,
        p_borrow_date: body.borrowDate,
        p_return_date: body.returnDate,
        p_items: [{ inventoryId: lineId, quantity: 200 }],
    });
});

test('a replayed revision returns the original saved version and current reviewed status', async (context) => {
    const reviseResult = { ...revisionResult, status: 'approved', replayed: true };

    const { url, queries } = await fixture(context, { role: 'student', reviseResult });

    const response = await putRevision(url);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ...reviseResult, status: 'Approved' });
    assert.equal(queries.length, 1);
});

const revisionRejections = {
    BOOKING_FORBIDDEN: [403, 'Only active student accounts can change booking requests.'],
    BOOKING_INVALID: [400, 'The changes could not be read. Reload the page and try again.'],
    BOOKING_DETAILS_INVALID: [400, 'Enter a subject and purpose.'],
    BOOKING_DATES_INVALID: [400, 'Choose a borrowing date from today onward and a return date on or after it.'],
    BOOKING_ITEMS_INVALID: [400, 'Check your items: each needs a valid quantity and may only appear once.'],
    BOOKING_ITEM_UNAVAILABLE: [409, 'An item is no longer available. Reload the page to update your request.'],
    BOOKING_STOCK_EXCEEDED: [409, 'An item no longer has enough stock. Reload the page and lower the quantity.'],
    BOOKING_NOT_FOUND: [404, 'Request not found.'],
    BOOKING_NOT_EDITABLE: [409, 'Lab staff have already reviewed this request, so it can no longer be changed. Your changes were not saved.'],
    BOOKING_EDIT_STALE: [409, 'This request changed after you opened it. Review the saved details, then save your changes again.'],
    BOOKING_EDIT_CONFLICT: [409, "These changes don't match the save already in progress. Reload the request, then make your changes again."],
};

for (const [code, [status, message]] of Object.entries(revisionRejections)) {
    test(`revision maps ${code} to a safe rejection without retrying`, async (context) => {
        const { url, queries } = await fixture(context, { role: 'student', reviseError: code });

        const response = await putRevision(url);

        assert.equal(response.status, status);
        assert.deepEqual(await response.json(), { error: { code, message } });
        assert.equal(queries.length, 1);
    });
}

for (const [name, options] of Object.entries({
    'an unknown database error': { reviseError: 'Private provider details' },
    'a mismatched result ID': { reviseResult: { ...revisionResult, id: lineId } },
    'a new revision reported as approved': { reviseResult: { ...revisionResult, status: 'approved' } },
})) {
    test(`revision treats ${name} as an uncertain outcome without retrying`, async (context) => {
        const { url, queries } = await fixture(context, { role: 'student', ...options });

        const response = await putRevision(url);

        assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), {
            error: { code: 'REVISION_UNAVAILABLE', message: "We couldn't confirm your changes were saved. Check again; they won't be saved twice." },
        });
        assert.equal(queries.length, 1);
    });
}

test('revision rejects malformed bodies, request IDs and versions before calling the database', async (context) => {
    const { url, queries } = await fixture(context, { role: 'student' });

    for (const [body, id] of [[{}, bookingId], [revision(), 'bad-id'], [revision({ expectedUpdatedAt: '2026-11-20' }), bookingId]]) {
        const response = await putRevision(url, body, id);

        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), {
            error: { code: 'BOOKING_INVALID', message: revisionRejections.BOOKING_INVALID[1] },
        });
    }

    assert.equal(queries.length, 0);
});

test('staff accounts cannot send a revision to the database', async (context) => {
    const { url, queries } = await fixture(context);

    assert.equal((await putRevision(url)).status, 403);
    assert.equal(queries.length, 0);
});

function postCancellation(api, path, body) {
    return fetch(`${api}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

const ownCancellationPath = `/bookings/${bookingId}/cancel`;

const staffCancellationPath = `/admin${ownCancellationPath}`;

test('student cancellation forwards one version-checked cancel RPC with the optional reason', async (context) => {
    const { api, queries } = await fixture(context, { role: 'student' });

    for (const [index, reason] of ['Plans changed', '', undefined].entries()) {
        const response = await postCancellation(api, ownCancellationPath, { expectedUpdatedAt: cancellationVersion, reason });

        assert.equal(response.status, 200);

        assert.deepEqual(await response.json(), { ...cancellationResult, status: 'Cancelled' });

        assert.equal(queries.length, index + 1);

        assert.match(queries[index].url.pathname, /\/rpc\/cancel_booking$/);

        assert.deepEqual(JSON.parse(queries[index].init.body), {
            p_request_id: bookingId, p_expected_updated_at: cancellationVersion, p_action: 'cancel', p_reason: reason ?? null,
        });
    }
});

test('admin cancellation and lab aid expiry each forward the action, version and reason once', async (context) => {
    for (const [role, action, kind] of [['admin', 'cancel', 'cancelled'], ['lab_aid', 'expire', 'expired']]) {
        const cancelResult = { ...cancellationResult, kind, released: 2 };

        const { api, queries } = await fixture(context, { role, cancelResult });

        const response = await postCancellation(api, staffCancellationPath, {
            action, expectedUpdatedAt: cancellationVersion, reason: 'Booking unclaimed',
        });

        assert.equal(response.status, 200);

        assert.deepEqual(await response.json(), { ...cancelResult, status: 'Cancelled' });

        assert.equal(queries.length, 1);

        assert.match(queries[0].url.pathname, /\/rpc\/cancel_booking$/);

        assert.deepEqual(JSON.parse(queries[0].init.body), {
            p_request_id: bookingId, p_expected_updated_at: cancellationVersion, p_action: action, p_reason: 'Booking unclaimed',
        });
    }
});

test('cancellation exposes known database rejections with the public status and message', async (context) => {
    const rejections = [
        ['BOOKING_FORBIDDEN', 403, 'Your account cannot cancel this request.'],
        ['BOOKING_INVALID', 400, 'The cancellation could not be read. Refresh and try again.'],
        ['BOOKING_NOT_FOUND', 404, 'Request not found.'],
        ['BOOKING_NOT_CANCELLABLE', 409, 'This request can no longer be cancelled. Refresh to see its current status.'],
        ['BOOKING_CONFLICT', 409, 'This request changed after you opened it. Refresh, then try again.'],
        ['BOOKING_REASON_REQUIRED', 400, 'Enter a reason before cancelling this booking.'],
        ['BOOKING_PICKUP_NOT_DUE', 409, 'This booking can be expired only after its pickup date has passed.'],
        ['BOOKING_STOCK_INCONSISTENT', 409, "Stock records for this booking don't match. Nothing was released. Ask an admin to check the item balances."],
    ];

    for (const [code, status, message] of rejections) {
        const { api, queries } = await fixture(context, { cancelError: code });

        const response = await postCancellation(api, staffCancellationPath, {
            action: 'expire', expectedUpdatedAt: cancellationVersion, reason: 'Unclaimed',
        });

        assert.equal(response.status, status, code);

        assert.deepEqual(await response.json(), { error: { code, message } });

        assert.equal(queries.length, 1);
    }
});

test('unknown database failures and malformed cancellation results require a refresh without retry or provider details', async (context) => {
    for (const options of [
        { cancelError: 'Private provider error' },
        { cancelResult: { ...cancellationResult, id: lineId } },
        { cancelResult: { ...cancellationResult, reference: 1 } },
        { cancelResult: { ...cancellationResult, status: 'approved' } },
        { cancelResult: { ...cancellationResult, kind: 'other' } },
        { cancelResult: { ...cancellationResult, updatedAt: 'invalid' } },
        { cancelResult: { ...cancellationResult, released: -1 } },
        { cancelResult: { ...cancellationResult, released: Number.MAX_SAFE_INTEGER + 1 } },
    ]) {
        const { api, queries } = await fixture(context, { ...options, role: 'student' });

        const response = await postCancellation(api, ownCancellationPath, { expectedUpdatedAt: cancellationVersion });

        assert.equal(response.status, 503);

        assert.deepEqual(await response.json(), { error: {
            code: 'CANCEL_UNAVAILABLE',
            message: "We couldn't confirm the cancellation. Refresh to see the current status before trying again.",
        } });

        assert.equal(queries.length, 1);
    }
});

test('invalid cancellation input and cross-role calls never reach the database', async (context) => {
    const student = await fixture(context, { role: 'student' });

    const staff = await fixture(context, { role: 'admin' });

    const ownBody = { expectedUpdatedAt: cancellationVersion };

    const staffBody = { ...ownBody, action: 'cancel', reason: 'Unclaimed' };

    for (const [api, path, body] of [
        [student.api, '/bookings/not-a-uuid/cancel', ownBody],
        [student.api, ownCancellationPath, { expectedUpdatedAt: 'invalid' }],
        [student.api, ownCancellationPath, { ...ownBody, action: 'cancel' }],
        [student.api, ownCancellationPath, { ...ownBody, reason: 'a'.repeat(2001) }],
        [staff.api, staffCancellationPath, { ...staffBody, action: 'deny' }],
        [staff.api, staffCancellationPath, { ...staffBody, operationId: lineId }],
        [staff.api, staffCancellationPath, { ...staffBody, reason: undefined }],
    ]) {
        const response = await postCancellation(api, path, body);

        assert.equal(response.status, 400);

        assert.equal((await response.json()).error.code, 'BOOKING_INVALID');
    }

    assert.equal((await postCancellation(student.api, staffCancellationPath, staffBody)).status, 403);

    assert.equal((await postCancellation(staff.api, ownCancellationPath, ownBody)).status, 403);

    assert.equal(student.queries.length, 0);

    assert.equal(staff.queries.length, 0);
});

test('booking details expose cancellation metadata and owner attribution without the actor ID', async (context) => {
    const cancellationFields = {
        cancellation_kind: 'cancelled', cancellation_reason: 'Plans changed', cancelled_at: cancellationVersion,
    };

    const student = await fixture(context, {
        role: 'student', receiptStatus: 'cancelled', cancellationFields: { ...cancellationFields, cancelled_by: studentId },
    });

    const staff = await fixture(context, {
        receiptStatus: 'cancelled', cancellationFields: { ...cancellationFields, cancelled_by: lineId, requester_id: studentId },
    });

    for (const [url, key, byOwner] of [
        [`${student.api}/bookings/${bookingId}`, 'request', true],
        [`${staff.url}/${bookingId}`, 'booking', false],
    ]) {
        const response = await fetch(url);

        assert.equal(response.status, 200);

        const detail = (await response.json())[key];

        assert.equal(detail.cancellation_kind, cancellationFields.cancellation_kind);

        assert.equal(detail.cancellation_reason, cancellationFields.cancellation_reason);

        assert.equal(detail.cancelled_at, cancellationFields.cancelled_at);

        assert.equal(detail.cancelled_by_owner, byOwner);

        assert.equal(Object.hasOwn(detail, 'cancelled_by'), false);
    }
});
