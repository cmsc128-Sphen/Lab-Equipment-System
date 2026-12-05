const test = require('node:test');

const assert = require('node:assert/strict');

const express = require('express');

const { createClient } = require('@supabase/supabase-js');

const { createBookingsRouter } = require('../bookings');

const owner = '11111111-1111-4111-8111-111111111111';

const bookingId = '22222222-2222-4222-8222-222222222222';

async function fixture(context, { role = 'student', foreign = false, missing = false, truncated = false, inspectionFailure = false } = {}) {
    const queries = [];

    const supabase = createClient('https://activity-test.supabase.co', 'publishable-test', {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: async (input, init) => {
            const url = new URL(input);

            queries.push(url);

            const table = url.pathname.split('/').at(-1);

            const object = new Headers(init.headers).get('Accept') === 'application/vnd.pgrst.object+json';

            if (inspectionFailure && table === 'return_inspections') return Response.json({ message: 'Private upstream detail' }, { status: 500 });

            const rows = table === 'requests' ? missing ? [] : [{
                id: bookingId, requester_id: foreign ? 'foreign-user' : owner,
                request_no: 'REQ-1', status: 'claimed', cancelled_by: null,
            }] : table === 'request_items' ? [
                { id: 'line-1', request_id: bookingId, item_name: 'Matching beaker' },
                { id: 'line-2', request_id: bookingId, item_name: 'Other item from same request' },
            ] : table === 'request_fulfillments' ? [{ request_item_id: 'line-1', qty_issued: 300, qty_outstanding: 100 }] : [];

            const count = truncated && table === 'request_items' ? 3 : rows.length;

            return Response.json(object ? rows[0] ?? null : rows, { headers: { 'Content-Range': `0-${Math.max(0, rows.length - 1)}/${count}` } });
        } },
    });

    const app = express();

    app.use('/api', createBookingsRouter((request, _response, next) => {
        request.auth = { user: { id: owner }, profile: { role }, supabase };

        next();
    }));

    const server = app.listen(0, '127.0.0.1');

    await new Promise((resolve) => server.once('listening', resolve));

    context.after(async () => {
        server.closeAllConnections();

        await new Promise((resolve) => server.close(resolve));
    });

    return { url: `http://127.0.0.1:${server.address().port}/api/bookings`, queries };
}

test('activity pagination filters parent requests and returns all their items after an item-name search', async (context) => {
    const { url, queries } = await fixture(context);

    // Two item lines must still count as one request, even when only one matches search.
    const response = await fetch(`${url}/activity?page=2&limit=4&dateRange=all&search=beaker&status=claimed`);

    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.total, 1);
    assert.equal(body.requests.length, 1);
    assert.equal(body.requests[0].items.length, 2);
    assert.equal(body.requests[0].requester_id, undefined);

    const parents = queries[0].searchParams;

    assert.equal(parents.get('requester_id'), `eq.${owner}`);
    assert.equal(parents.get('offset'), '4');
    assert.equal(parents.get('limit'), '4');
    assert.equal(parents.get('status'), 'eq.claimed');
    assert.equal(parents.get('matched_items.item_name'), 'ilike.%beaker%');
    assert.equal(parents.get('or'), '(request_no.ilike."%beaker%",matched_items.not.is.null)');
    assert.equal(queries.find((query) => query.pathname.endsWith('/request_items')).searchParams.get('item_name'), null);
});

test('activity detail hides a missing or foreign request and stops before reading its lifecycle', async (context) => {
    const { url, queries } = await fixture(context, { missing: true });

    const response = await fetch(`${url}/${bookingId}/activity`);

    assert.equal(response.status, 404);
    assert.equal(queries.length, 1);
    assert.equal(queries[0].searchParams.get('requester_id'), `eq.${owner}`);
});

test('activity fails closed on foreign data, incomplete item reads and failed inspection reads', async (context) => {
    for (const scenario of [{ foreign: true }, { truncated: true }, { inspectionFailure: true }]) {
        const { url } = await fixture(context, scenario);

        const response = await fetch(`${url}/activity?dateRange=all`);

        assert.equal(response.status, 503);
        assert.equal(JSON.stringify(await response.json()).includes('Private upstream'), false);
    }
});

test('activity rejects invalid filters and staff callers before sending database queries', async (context) => {
    const student = await fixture(context);

    for (const query of ['page=0', 'limit=21', 'status=overdue', 'dateRange=tomorrow', 'owner=other']) {
        assert.equal((await fetch(`${student.url}/activity?${query}`)).status, 400);
    }

    assert.equal(student.queries.length, 0);

    const staff = await fixture(context, { role: 'admin' });

    assert.equal((await fetch(`${staff.url}/activity`)).status, 403);
    assert.equal(staff.queries.length, 0);
});
