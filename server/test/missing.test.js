const test = require('node:test');

const assert = require('node:assert/strict');

const express = require('express');

const { createBookingsRouter } = require('../bookings/routes');

const id = '11111111-1111-4111-8111-111111111111';

const version = '2026-12-04T00:00:00.123456+00:00';

async function fixture(context, { role = 'admin', result, error } = {}) {
    const calls = [];

    const app = express();

    app.use(express.json());

    app.use('/api', createBookingsRouter((request, _response, next) => {
        request.auth = { profile: { role }, supabase: { rpc(name, args) {
            calls.push({ name, args });

            return { abortSignal: async () => ({ data: result ?? { requestId: id, reference: 'REQ-1', updatedAt: version,
                at: args.p_at, page: args.p_page, limit: args.p_limit, total: 0, balances: [], incidents: [] }, error }) };
        } } };

        next();
    }));

    const server = app.listen(0, '127.0.0.1');

    await new Promise((resolve) => server.once('listening', resolve));

    context.after(async () => {
        server.closeAllConnections();

        await new Promise((resolve) => server.close(resolve));
    });

    const url = `http://127.0.0.1:${server.address().port}/api`;

    return { calls, get: (path) => fetch(url + path), post: (path, body) => fetch(url + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }) };
}

test('staff and owner missing reads pass bounded filters to the user-scoped database guard', async (context) => {
    for (const role of ['admin', 'lab_aid', 'student']) {
        const api = await fixture(context, { role });

        const response = await api.get(`/${role === 'student' ? '' : 'admin/'}bookings/${id}/missing?page=2&limit=3&at=${encodeURIComponent(version)}`);

        assert.equal(response.status, 200);

        assert.equal(response.headers.get('cache-control'), 'no-store');

        assert.deepEqual(api.calls[0], { name: 'get_booking_missing', args: { p_request_id: id, p_page: 2, p_limit: 3, p_at: version } });
    }
});

test('invalid missing-history filters and student staff routes never call the RPC', async (context) => {
    const api = await fixture(context);

    for (const query of ['page=0', 'limit=21', 'page=1&page=2', 'at=bad', 'owner=someone']) {
        assert.equal((await api.get(`/admin/bookings/${id}/missing?${query}`)).status, 400);
    }

    assert.equal(api.calls.length, 0);

    const student = await fixture(context, { role: 'student' });

    assert.equal((await student.get(`/admin/bookings/${id}/missing`)).status, 403);

    assert.equal(student.calls.length, 0);
});

test('foreign-owner guards stay not-found and incomplete upstream reads fail safely', async (context) => {
    const foreign = await fixture(context, { role: 'student', error: { message: 'LIFECYCLE_NOT_FOUND' } });

    assert.equal((await foreign.get(`/bookings/${id}/missing`)).status, 404);

    const incomplete = await fixture(context, { result: { requestId: id, page: 1, limit: 20, total: 1, incidents: [] } });

    const response = await incomplete.get(`/admin/bookings/${id}/missing`);

    assert.equal(response.status, 503);

    assert.equal((await response.json()).error.code, 'MISSING_READ_UNAVAILABLE');
});

test('missing writes retain original replay receipts while students and aides cannot authorize loss', async (context) => {
    const operationId = '22222222-2222-4222-8222-222222222222';

    const incidentId = '33333333-3333-4333-8333-333333333333';

    const result = { requestId: id, requestReference: 'REQ-1', updatedAt: version, operationId, replayed: true,
        bookingStatus: 'claimed', incidents: [{ incidentId, unresolvedQuantity: 0 }] };

    const loss = { operationId, expectedUpdatedAt: version, reason: 'Confirmed loss', items: [{ missingIncidentId: incidentId, quantity: 100 }] };

    const admin = await fixture(context, { result });

    assert.equal((await admin.post(`/admin/bookings/${id}/loss`, loss)).status, 200);

    assert.equal(admin.calls[0].args.p_expected_updated_at, version);

    assert.deepEqual(admin.calls[0].args.p_items, loss.items);

    for (const role of ['student', 'lab_aid']) {
        const denied = await fixture(context, { role, result });

        assert.equal((await denied.post(`/admin/bookings/${id}/loss`, loss)).status, 403);

        assert.equal(denied.calls.length, 0);
    }

    // An incomplete receipt is an unknown save outcome, not permission to send a new operation.
    const invalid = await fixture(context, { result: { ...result, incidents: [] } });

    assert.equal((await invalid.post(`/admin/bookings/${id}/loss`, loss)).status, 503);
});
