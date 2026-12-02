const test = require('node:test');

const assert = require('node:assert/strict');

const express = require('express');

const { createBookingsRouter } = require('../bookings');

const { createInventoryRouter } = require('../inventory');

const { createStaffRouter } = require('../staff');

const { mutationContracts } = require('../contracts/mutations');

const { isStoredQuantity, validCalendarDate } = require('../contracts/validation');

const itemId = '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc';

const operationId = 'a6b340cc-ccb0-4140-a6f3-387f8c38af3a';

test('mutation failures preserve each public recovery contract and never retry implicitly', async (context) => {
    const calls = [];

    const app = express();

    app.use(express.json());

    function authenticate(request, _response, next) {
        request.auth = {
            user: { id: itemId },
            profile: { role: request.headers['x-test-role'] },
            supabase: {
                rpc(name, args) {
                    calls.push({ name, args });

                    // An unknown database failure may have happened after commit.
                    return { abortSignal: async () => ({ error: { message: 'Private database detail' } }) };
                },
            },
        };

        next();
    }

    app.use('/api', createBookingsRouter(authenticate));

    app.use('/api', createInventoryRouter(authenticate));

    app.use('/api', createStaffRouter(authenticate));

    const server = app.listen(0, '127.0.0.1');

    await new Promise((resolve) => server.once('listening', resolve));

    context.after(async () => {
        server.closeAllConnections();

        await new Promise((resolve) => server.close(resolve));
    });

    const cases = [
        { name: 'submitBooking', path: '/bookings', role: 'student', body: {
            submissionKey: operationId, subject: 'Chem 16', purpose: 'Research',
            borrowDate: '2026-12-01', returnDate: '2026-12-02', items: [{ inventoryId: itemId, quantity: 200 }],
        } },
        { name: 'reviewBooking', path: `/admin/bookings/${itemId}/decision`, role: 'admin', body: {
            action: 'approved', updatedAt: '2026-12-01T00:00:00Z', allocations: [{ id: itemId, quantity: 200 }],
        } },
        { name: 'adjustStock', path: `/admin/inventory/${itemId}/adjust`, role: 'admin', body: {
            operationId, adjustmentType: 'add', quantity: 200, expectedUpdatedAt: '2026-12-01T00:00:00Z', reason: 'New stock',
        } },
        { name: 'createItem', path: '/admin/inventory', role: 'admin', body: {
            code: 'TEST-BEAKER', name: 'Test beaker', type: 'equipment', categoryId: 'glassware',
            unit: 'pcs', returnPolicy: 'reusable', initialStock: 200, lowStockThreshold: 100,
        } },
        { name: 'reviseBooking', path: `/bookings/${itemId}`, method: 'PUT', role: 'student', body: {
            operationId, expectedUpdatedAt: '2026-12-01T00:00:00Z', subject: 'Chem 16', purpose: 'Research',
            borrowDate: '2026-12-01', returnDate: '2026-12-02', items: [{ inventoryId: itemId, quantity: 200 }],
        } },
        { name: 'cancelBooking', path: `/bookings/${itemId}/cancel`, role: 'student', body: {
            expectedUpdatedAt: '2026-12-01T00:00:00Z',
        } },
        { name: 'setStaffDuty', path: '/staff/me/duty', method: 'PATCH', role: 'admin', body: { isOnDuty: true } },
    ];

    for (const scenario of cases) {
        const contract = mutationContracts[scenario.name];

        const before = calls.length;

        const response = await fetch(`http://127.0.0.1:${server.address().port}/api${scenario.path}`, {
            method: scenario.method ?? 'POST',
            headers: { 'Content-Type': 'application/json', 'x-test-role': scenario.role },
            body: JSON.stringify(scenario.body),
        });

        const body = await response.json();

        assert.equal(response.status, 503, scenario.name);

        assert.equal(body.error.code, contract.uncertainCode, scenario.name);

        assert.equal(calls.length, before + 1, `${scenario.name} must not retry automatically`);

        assert.equal(calls[before].name, contract.rpc);

        assert.doesNotMatch(JSON.stringify(body), /Private database detail/);
    }

    // Replayable operations must forward the original key and integer hundredths unchanged.
    assert.equal(calls[0].args.p_submission_key, operationId);

    assert.equal(calls[0].args.p_items[0].quantity, 200);

    assert.equal(calls[2].args.p_operation_id, operationId);

    assert.equal(calls[2].args.p_quantity, 200);

    assert.equal(calls[4].args.p_operation_id, operationId);

    assert.equal(calls[4].args.p_expected_updated_at, cases[4].body.expectedUpdatedAt);

    assert.equal(calls[4].args.p_items[0].quantity, 200);
});

test('shared quantity and calendar rules reject lossy inputs without scaling stored units again', () => {
    assert.equal(isStoredQuantity(200, { unit: 'pcs', allowZero: false }), true);

    assert.equal(isStoredQuantity(25, { unit: 'mL' }), true);

    for (const value of [-1, 1.25, '200', Infinity, Number.MAX_SAFE_INTEGER + 1]) {
        assert.equal(isStoredQuantity(value), false);
    }

    assert.equal(isStoredQuantity(150, { unit: 'pcs' }), false);

    assert.equal(isStoredQuantity(0, { allowZero: false }), false);

    assert.equal(validCalendarDate('2028-02-29'), true);

    for (const value of ['2026-02-29', '2026-13-01', '2026-12-01T00:00:00Z', '', null]) {
        assert.equal(validCalendarDate(value), false);
    }
});
