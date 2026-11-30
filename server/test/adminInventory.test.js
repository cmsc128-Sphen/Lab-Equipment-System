const test = require('node:test');

const assert = require('node:assert/strict');

const express = require('express');

const { createInventoryRouter } = require('../inventory');

const itemId = '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc';

const operationId = 'a6b340cc-ccb0-4140-a6f3-387f8c38af3a';

async function fixture(context, options = {}) {
    const calls = [];

    const app = express();

    app.use(express.json());

    app.use('/api', createInventoryRouter((request, _response, next) => {
        request.auth = { profile: { role: options.role ?? 'admin' }, supabase: {
            rpc(name, args) {
                calls.push({ name, args });

                return { abortSignal: async () => ({ error: options.error,
                    data: name === 'create_inventory_item'
                        ? { id: itemId, code: args.p_code, name: args.p_name }
                        : { itemId, updatedAt: '2026-11-30T00:01:00Z', replayed: true },
                }) };
            },
        } };

        next();
    }));

    const server = app.listen(0, '127.0.0.1');

    await new Promise((resolve) => server.once('listening', resolve));

    context.after(async () => {
        server.closeAllConnections();

        await new Promise((resolve) => server.close(resolve));
    });

    async function adjust(overrides = {}) {
        return fetch(`http://127.0.0.1:${server.address().port}/api/admin/inventory/${itemId}/adjust`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ adjustmentType: 'add', quantity: 100, operationId,
                expectedUpdatedAt: '2026-11-30T00:00:00Z', reason: 'Test restock', ...overrides }),
        });
    }

    async function create(overrides = {}) {
        return fetch(`http://127.0.0.1:${server.address().port}/api/admin/inventory`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: 'TEST-BEAKER', name: 'Test beaker', type: 'equipment',
                categoryId: 'glassware', unit: 'pcs', returnPolicy: 'reusable',
                initialStock: 600, lowStockThreshold: 500, ...overrides }),
        });
    }

    return { adjust, create, calls };
}

test('stock adjustment preserves its operation key and saved version through one user-scoped RPC', async (context) => {
    const { adjust, calls } = await fixture(context);

    const response = await adjust();

    assert.equal(response.status, 200);

    assert.equal((await response.json()).result.replayed, true);

    assert.equal(calls[0].args.p_operation_id, operationId);

    assert.equal(calls[0].args.p_expected_updated_at, '2026-11-30T00:00:00Z');
});

test('item creation normalizes identity and preserves initial stock, threshold and return policy', async (context) => {
    const { create, calls } = await fixture(context);

    // Human quantities were scaled once by the form, and must stay unchanged here.
    const response = await create({ code: ' test-beaker ', name: ' Test beaker ' });

    assert.equal(response.status, 201);

    assert.equal((await response.json()).item.code, 'TEST-BEAKER');

    assert.equal(calls[0].name, 'create_inventory_item');

    assert.equal(calls[0].args.p_initial_stock, 600);

    assert.equal(calls[0].args.p_low_stock_threshold, 500);

    assert.equal(calls[0].args.p_return_policy, 'reusable');
});

test('student creation and invalid stock precision fail before database writes', async (context) => {
    const student = await fixture(context, { role: 'student' });

    assert.equal((await student.create()).status, 403);

    assert.equal(student.calls.length, 0);

    const staff = await fixture(context);

    for (const overrides of [{ initialStock: 50 }, { lowStockThreshold: 50 },
        { initialStock: Number.MAX_SAFE_INTEGER + 1 }, { specification: 'x'.repeat(1001) },
        { location: 'x'.repeat(201) }, { categoryId: 'invalid category' }]) {
        assert.equal((await staff.create(overrides)).status, 400);
    }

    assert.equal(staff.calls.length, 0);
});

test('creation returns safe duplicate and authorization errors without exposing database failures', async (context) => {
    for (const [error, status, code] of [
        [{ code: '23505', message: 'Private duplicate detail' }, 409, 'DUPLICATE_CODE'],
        [{ message: 'ITEM_CREATE_FORBIDDEN' }, 403, 'FORBIDDEN'],
        [{ message: 'Private database failure' }, 503, 'CREATE_FAILED'],
    ]) {
        const { create } = await fixture(context, { error });

        const response = await create();

        const body = await response.json();

        assert.equal(response.status, status);

        assert.equal(body.error.code, code);

        assert.doesNotMatch(JSON.stringify(body), /Private/);
    }
});

test('student writes and invalid replay/version inputs never reach the stock RPC', async (context) => {
    const student = await fixture(context, { role: 'student' });

    assert.equal((await student.adjust()).status, 403);

    assert.equal(student.calls.length, 0);

    const staff = await fixture(context);

    for (const overrides of [{ operationId: null }, { expectedUpdatedAt: null }, { quantity: 0 }]) {
        assert.equal((await staff.adjust(overrides)).status, 400);
    }

    assert.equal(staff.calls.length, 0);
});

test('unknown RPC errors remain uncertain and do not expose provider details', async (context) => {
    const { adjust } = await fixture(context, { error: { message: 'Private database error' } });

    const response = await adjust();

    assert.equal(response.status, 503);

    const body = await response.json();

    assert.equal(body.error.code, 'ADJUST_UNCERTAIN');

    assert.doesNotMatch(JSON.stringify(body), /Private database error/);
});
