const test = require('node:test');

const assert = require('node:assert/strict');

const express = require('express');

const { createInventoryRouter } = require('../inventory/routes');

const itemId = '11111111-1111-4111-8111-111111111111';

const eventId = '22222222-2222-4222-8222-222222222222';

async function fixture(context, options = {}) {
    const calls = [];

    const app = express();

    app.use(express.json());

    const query = {};

    for (const method of ['select', 'eq', 'order', 'range']) {
        query[method] = (...args) => {
            calls.push({ method, args });

            return query;
        };
    }

    query.abortSignal = async () => ({
        data: options.rows ?? [{ id: eventId, item_id: itemId, action: 'retired', created_at: '2026-12-05T00:00:00Z' }],
        count: options.count ?? 41,
        error: options.error ?? null,
    });

    app.use('/api', createInventoryRouter((request, _response, next) => {
        request.auth = {
            profile: { role: options.role ?? 'lab_aid' },
            supabase: {
                from(table) {
                    calls.push({ method: 'from', args: [table] });

                    return query;
                },
            },
        };

        next();
    }));

    const server = app.listen(0, '127.0.0.1');

    await new Promise((resolve) => server.once('listening', resolve));

    context.after(async () => {
        server.closeAllConnections();

        await new Promise((resolve) => server.close(resolve));
    });

    return {
        calls,
        get: (suffix = '', id = itemId) => fetch(`http://127.0.0.1:${server.address().port}/api/admin/inventory/${id}/audit${suffix}`),
    };
}

test('staff history reads filter one item/action and paginate with a stable timestamp and ID order', async (context) => {
    const api = await fixture(context);

    const response = await api.get('?page=2&limit=20&action=retired');

    const body = await response.json();

    assert.equal(response.status, 200);

    assert.equal(body.total, 41);

    assert.equal(body.truncated, true);

    // The backend bounds the read instead of downloading every inventory event.
    assert.ok(api.calls.some((call) => call.method === 'eq' && call.args[0] === 'item_id' && call.args[1] === itemId));

    assert.ok(api.calls.some((call) => call.method === 'eq' && call.args[0] === 'action' && call.args[1] === 'retired'));

    assert.deepEqual(api.calls.filter((call) => call.method === 'order').map((call) => call.args),
        [['created_at', { ascending: false }], ['id', { ascending: false }]]);

    assert.deepEqual(api.calls.find((call) => call.method === 'range').args, [20, 39]);
});

test('students and malformed audit queries cannot reach the database', async (context) => {
    const student = await fixture(context, { role: 'student' });

    assert.equal((await student.get()).status, 403);

    assert.equal(student.calls.length, 0);

    const staff = await fixture(context);

    for (const suffix of ['?limit=51', '?page=0', '?page=10001', '?action=unknown', '?search=private', '?page=1&page=2']) {
        assert.equal((await staff.get(suffix)).status, 400, suffix);
    }

    assert.equal((await staff.get('', 'bad-id')).status, 400);

    assert.equal(staff.calls.length, 0);
});

test('empty history is distinct from upstream failure and mismatched audit rows', async (context) => {
    const empty = await fixture(context, { rows: [], count: 0 });

    assert.deepEqual(await (await empty.get()).json(), { entries: [], total: 0, page: 1, limit: 20, truncated: false });

    // Private provider messages and unrelated item history must not reach the client.
    for (const options of [
        { error: { message: 'Private provider failure' } },
        { rows: [{ id: eventId, item_id: eventId, action: 'retired', created_at: '2026-12-05T00:00:00Z' }] },
    ]) {
        const failed = await fixture(context, options);

        const response = await failed.get();

        assert.equal(response.status, 503);

        const body = await response.json();

        assert.equal(body.error.code, 'INVENTORY_AUDIT_UNAVAILABLE');

        assert.doesNotMatch(JSON.stringify(body), /Private provider/);
    }
});
