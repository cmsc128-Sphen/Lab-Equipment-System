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
                    data: { itemId, updatedAt: '2026-11-30T00:01:00Z', replayed: true },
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

    return { adjust, calls };
}

test('stock adjustment preserves its operation key and saved version through one user-scoped RPC', async (context) => {
    const { adjust, calls } = await fixture(context);

    const response = await adjust();

    assert.equal(response.status, 200);

    assert.equal((await response.json()).result.replayed, true);

    assert.equal(calls[0].args.p_operation_id, operationId);

    assert.equal(calls[0].args.p_expected_updated_at, '2026-11-30T00:00:00Z');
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
