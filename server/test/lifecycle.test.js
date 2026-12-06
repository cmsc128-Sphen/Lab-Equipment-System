const test = require('node:test');

const assert = require('node:assert/strict');

const express = require('express');

const { createBookingsRouter } = require('../bookings/routes');

const { createInventoryRouter } = require('../inventory/routes');

const { createClient } = require('@supabase/supabase-js');

const target = '11111111-1111-4111-8111-111111111111';

const secondary = '22222222-2222-4222-8222-222222222222';

const operationId = '33333333-3333-4333-8333-333333333333';

const version = '2026-12-03T00:00:00.123456+00:00';

const common = { operationId, expectedUpdatedAt: version, items: [{ requestItemId: secondary, quantity: 100 }] };

async function fixture(context, { role = 'admin', error = null, result = null } = {}) {
    const calls = [];

    const app = express();

    const authenticate = (request, _response, next) => {
        request.auth = {
            profile: { id: 'test-actor', role },
            supabase: {
                rpc(name, args) {
                    calls.push({ name, args });

                    return { abortSignal: async () => ({ data: result, error }) };
                },
            },
        };

        next();
    };

    app.use(express.json());

    app.use('/api', createBookingsRouter(authenticate), createInventoryRouter(authenticate));

    const server = app.listen(0, '127.0.0.1');

    await new Promise((resolve) => server.once('listening', resolve));

    context.after(async () => {
        server.closeAllConnections();

        await new Promise((resolve) => server.close(resolve));
    });

    return {
        calls,
        send: (route, body = common, method = 'POST') => fetch(`http://127.0.0.1:${server.address().port}/api${route}`, {
            method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        }),
    };
}

test('pickup and return HTTP adapters preserve exact versions, quantities and operation IDs', async (context) => {
    for (const [role, route, rpc, extra] of [
        ['lab_aid', `/admin/bookings/${target}/pickup`, 'checkout_booking', { status: 'claimed', reference: 'REQ-1' }],
        ['lab_aid', `/admin/bookings/${target}/returns`, 'record_booking_return',
            { status: 'inspected', returnId: secondary, inspectionId: secondary, requestReference: 'REQ-1',
                bookingStatus: 'claimed', returnReference: 'RET-1', returnUpdatedAt: version }],
    ]) {
        const result = { requestId: target, operationId, updatedAt: version, replayed: true, ...extra };

        const api = await fixture(context, { role, result });

        const response = await api.send(route);

        assert.equal(response.status, 200);

        assert.deepEqual(await response.json(), { ok: true, result });

        assert.equal(api.calls[0].name, rpc);

        assert.equal(api.calls[0].args.p_expected_updated_at, version);

        assert.deepEqual(api.calls[0].args.p_items, common.items);

        assert.equal(api.calls[0].args.p_operation_id, operationId);
    }
});

test('quota rejection provides a safe 429 and Retry-After while malformed metadata stays uncertain', async (context) => {
    const error = { message: 'SUBMISSION_RATE_LIMITED', details: JSON.stringify({ kind: 'return', retryAfterSeconds: 600, resetAt: version }) };

    const api = await fixture(context, { role: 'lab_aid', error });

    const response = await api.send(`/admin/bookings/${target}/pickup`);

    assert.equal(response.status, 429);

    assert.equal(response.headers.get('Retry-After'), '600');

    assert.equal((await response.json()).error.retryAfterSeconds, 600);

    // Untrusted provider details must not become response headers or raw error text.
    const broken = await fixture(context, { role: 'lab_aid', error: { message: 'SUBMISSION_RATE_LIMITED', details: 'private provider text' } });

    const failure = await broken.send(`/admin/bookings/${target}/pickup`);

    assert.equal(failure.status, 503);

    assert.doesNotMatch(await failure.text(), /private provider/);
});

test('students cannot inspect or repair and lab aides cannot authorize losses or corrections', async (context) => {
    for (const [role, route, method = 'POST'] of [
        ['student', `/admin/returns/${target}/inspection`],
        ['student', `/admin/bookings/${target}/returns`],
        ['student', `/admin/inventory/${target}/damage/${secondary}/resolve`],
        ['student', `/admin/inventory/${target}/active`, 'PATCH'],
        ['lab_aid', `/admin/bookings/${target}/loss`],
        ['lab_aid', `/admin/bookings/${target}/chemical-usage/${secondary}/corrections`],
    ]) {
        const api = await fixture(context, { role });

        assert.equal((await api.send(route, common, method)).status, 403);

        assert.equal(api.calls.length, 0);
    }
});

test('inspection rejects malformed client intent and invalid saved receipts without reporting success', async (context) => {
    const api = await fixture(context, { result: { operationId, returnId: target, replayed: true, updatedAt: version } });

    for (const payload of [{ ...common, operationId: null }, { ...common, expectedUpdatedAt: 'not-a-version' },
        { ...common, stock: { available: 99999 } }, { ...common, items: [] }]) {
        assert.equal((await api.send(`/admin/returns/${target}/inspection`, payload)).status, 400);
    }

    assert.equal(api.calls.length, 0);

    // Missing inspection identity/status must leave the outcome unresolved.
    const response = await api.send(`/admin/returns/${target}/inspection`);

    assert.equal(response.status, 503);

    assert.equal((await response.json()).error.code, 'INSPECTION_UNCERTAIN');
});

test('guarded database conflicts map to safe lifecycle error codes', async (context) => {
    for (const [message, status] of [['LIFECYCLE_STALE', 409], ['LIFECYCLE_QUANTITY', 409],
        ['LIFECYCLE_OPERATION_CONFLICT', 409], ['LIFECYCLE_FORBIDDEN', 403], ['Private provider error', 503]]) {
        const api = await fixture(context, { error: { message } });

        const response = await api.send(`/admin/returns/${target}/inspection`);

        assert.equal(response.status, status);

        assert.doesNotMatch(await response.text(), /Private provider/);
    }
});

test('inventory state, rationing and incident resolutions connect to their guarded RPCs', async (context) => {
    const cases = [
        {
            route: `/admin/inventory/${target}/active`, method: 'PATCH', rpc: 'set_inventory_active',
            body: { operationId, expectedUpdatedAt: version, isActive: false, reason: 'Replaced equipment' },
            result: { itemId: target, isActive: false, auditId: secondary },
        },
        {
            route: `/admin/inventory/${target}/rationing`, method: 'PATCH', rpc: 'set_inventory_rationing',
            body: { operationId, expectedUpdatedAt: version, isRationed: true, rationLimit: 200, rationNote: 'Limit two', reason: 'Preserve stock' },
            result: { itemId: target, policy: { isRationed: true, rationLimit: 200, rationNote: 'Limit two' } },
        },
        {
            route: `/admin/inventory/${target}/damage/${secondary}/resolve`, method: 'POST', rpc: 'resolve_damaged_inventory',
            body: { operationId, expectedUpdatedAt: version, expectedItemUpdatedAt: version, action: 'repair', quantity: 100, reason: 'Verified repair' },
            result: { itemId: target, incidentId: secondary, action: 'repair', quantity: 100, unresolvedQuantity: 0, incidentUpdatedAt: version },
        },
    ];

    for (const scenario of cases) {
        const result = { operationId, updatedAt: version, replayed: false, ...scenario.result };

        const api = await fixture(context, { result });

        const response = await api.send(scenario.route, scenario.body, scenario.method);

        assert.equal(response.status, 200);

        assert.equal(api.calls[0].name, scenario.rpc);

        assert.equal(api.calls[0].args.p_expected_updated_at, version);
    }
});

test('catalogue state requires a boolean, reason and matching audit receipt', async (context) => {
    const api = await fixture(context);

    const intent = { operationId, expectedUpdatedAt: version, isActive: false, reason: 'Out of service' };

    // Malformed intent must never reach the database.
    for (const change of [{ isActive: 'false' }, { isActive: null }, { reason: '' }, { stock: 500 }]) {
        assert.equal((await api.send(`/admin/inventory/${target}/active`, { ...intent, ...change }, 'PATCH')).status, 400);
    }

    assert.equal(api.calls.length, 0);

    // A state change without a validated audit identity remains unconfirmed.
    const incomplete = await fixture(context, {
        result: { itemId: target, operationId, updatedAt: version, isActive: false, replayed: false },
    });

    const response = await incomplete.send(`/admin/inventory/${target}/active`, intent, 'PATCH');

    assert.equal(response.status, 503);

    assert.equal((await response.json()).error.code, 'CATALOGUE_STATE_UNCERTAIN');
});

test('booking quota errors are translated by the existing booking endpoint, not only return adapters', async (context) => {
    const app = express();

    const supabase = createClient('https://local-test.supabase.co', 'test-publishable-key', {
        auth: { persistSession: false },
        global: { fetch: async () => Response.json({ code: 'P0001', message: 'SUBMISSION_RATE_LIMITED',
            details: JSON.stringify({ kind: 'booking', retryAfterSeconds: 300, resetAt: version }) }, { status: 400 }) },
    });

    app.use(express.json());

    app.use('/api', createBookingsRouter((request, _response, next) => {
        request.auth = { profile: { role: 'student' }, supabase };

        next();
    }));

    const server = app.listen(0, '127.0.0.1');

    await new Promise((resolve) => server.once('listening', resolve));

    context.after(async () => {
        server.closeAllConnections();

        await new Promise((resolve) => server.close(resolve));
    });

    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/bookings`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionKey: operationId, subject: 'Chem 16', purpose: 'Research',
            borrowDate: '2026-12-03', returnDate: '2026-12-04', items: [{ inventoryId: target, quantity: 100 }] }),
    });

    assert.equal(response.status, 429);

    assert.equal(response.headers.get('Retry-After'), '300');

    assert.equal((await response.json()).error.kind, 'booking');
});

test('student return submission is retired without invoking a database mutation', async (context) => {
    const api = await fixture(context, { role: 'student' });

    const response = await api.send(`/bookings/${target}/returns`);

    assert.equal(response.status, 410);

    assert.equal(api.calls.length, 0);
});
