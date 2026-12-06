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
                        : { itemId, operationId: args.p_operation_id, updatedAt: '2026-11-30T00:01:00Z', replayed: true },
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

    async function edit(overrides = {}) {
        return fetch(`http://127.0.0.1:${server.address().port}/api/admin/inventory/${itemId}`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: '  Renamed beaker ', lowStockThreshold: 300, operationId,
                expectedUpdatedAt: '2026-11-30T00:00:00Z', ...overrides }),
        });
    }

    return { adjust, create, edit, calls };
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

test('detail edit sends permitted fields with its operation key and saved version', async (context) => {
    const { edit, calls } = await fixture(context);

    const response = await edit({ tags: ['glassware', 'borosilicate'], reason: ' Label correction ' });

    assert.equal(response.status, 200);

    assert.equal(calls[0].name, 'update_inventory_item_details');

    assert.deepEqual(calls[0].args, {
        p_item_id: itemId,
        p_expected_updated_at: '2026-11-30T00:00:00Z',
        p_name: 'Renamed beaker',
        p_specification: null,
        p_location: null,
        p_low_stock_threshold: 300,
        p_tags: ['glassware', 'borosilicate'],
        p_rationed: null,
        p_ration_limit: null,
        p_ration_explanation: null,
        p_reason: 'Label correction',
        p_operation_id: operationId,
    });
});

test('detail edit rejects stock, identity and malformed input before any database call', async (context) => {
    const student = await fixture(context, { role: 'student' });

    assert.equal((await student.edit()).status, 403);

    assert.equal(student.calls.length, 0);

    const staff = await fixture(context);

    for (const [overrides, code] of [
        [{ available: 900 }, 'FIELD_NOT_EDITABLE'], [{ stock: { total: 1 } }, 'FIELD_NOT_EDITABLE'],
        [{ unit: 'mL' }, 'FIELD_NOT_EDITABLE'], [{ type: 'chemical' }, 'FIELD_NOT_EDITABLE'],
        [{ returnPolicy: 'no_return' }, 'FIELD_NOT_EDITABLE'], [{ code: 'NEW-CODE' }, 'FIELD_NOT_EDITABLE'],
        [{ name: undefined, lowStockThreshold: undefined }, 'INVALID_EDIT'], [{ name: '   ' }, 'INVALID_EDIT'],
        [{ name: 'x'.repeat(201) }, 'INVALID_EDIT'], [{ specification: 'x'.repeat(1001) }, 'INVALID_EDIT'],
        [{ location: 'x'.repeat(201) }, 'INVALID_EDIT'], [{ lowStockThreshold: -1 }, 'INVALID_EDIT'],
        [{ lowStockThreshold: 1.5 }, 'INVALID_EDIT'], [{ operationId: null }, 'INVALID_EDIT'],
        [{ tags: 'glassware' }, 'INVALID_EDIT'], [{ tags: Array(21).fill('tag') }, 'INVALID_EDIT'],
        [{ tags: ['   '] }, 'INVALID_EDIT'],
        [{ expectedUpdatedAt: null }, 'INVALID_EDIT'], [{ reason: 'x'.repeat(2001) }, 'INVALID_EDIT'],
    ]) {
        const response = await staff.edit(overrides);

        assert.equal(response.status, 400, JSON.stringify(overrides));

        assert.equal((await response.json()).error.code, code, JSON.stringify(overrides));
    }

    assert.equal(staff.calls.length, 0);
});

test('detail edit returns the current saved details on a version conflict', async (context) => {
    const current = { name: 'Saved elsewhere', specification: '', location: 'Shelf 2', lowStockThreshold: 200,
        updatedAt: '2026-11-30T00:05:00.123456+00:00' };

    const { edit } = await fixture(context, { error: { message: `ITEM_EDIT_CONFLICT:${JSON.stringify(current)}` } });

    const response = await edit();

    assert.equal(response.status, 409);

    const body = await response.json();

    assert.equal(body.error.code, 'ITEM_CONFLICT');

    assert.deepEqual(body.error.currentItem, current);
});

test('detail edit maps known database errors and hides unknown ones', async (context) => {
    for (const [message, status, code] of [
        ['ITEM_EDIT_FORBIDDEN', 403, 'FORBIDDEN'], ['ITEM_EDIT_NOT_FOUND', 404, 'ITEM_NOT_FOUND'],
        ['ITEM_EDIT_NO_CHANGES', 400, 'NO_CHANGES'], ['WHOLE_PIECES_ONLY', 400, 'WHOLE_PIECES_ONLY'],
        ['OPERATION_ID_REUSED', 409, 'OPERATION_ID_REUSED'], ['Private database failure', 503, 'EDIT_UNCERTAIN'],
    ]) {
        const { edit } = await fixture(context, { error: { message } });

        const response = await edit();

        const body = await response.json();

        assert.equal(response.status, status, message);

        assert.equal(body.error.code, code, message);

        assert.doesNotMatch(JSON.stringify(body), /Private/);
    }
});
