const test = require('node:test');

const assert = require('node:assert/strict');

const express = require('express');

const { createClient } = require('@supabase/supabase-js');

const { createInventoryRouter } = require('../inventory/routes');

const { createBookingsRouter } = require('../bookings/routes');

const itemId = '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc';

const incidentId = '5f2a0475-8759-41a6-b0d2-58de0ff0fafe';

const sourceId = '2dd0e10f-aa15-4d25-9414-6658fb2bdc32';

async function fixture(context, { role = 'admin', incomplete = false } = {}) {
    const queries = [];

    const supabase = createClient('https://test.supabase.co', 'public-test-key', {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: async (input, init) => {
            const url = new URL(input);

            queries.push(url);

            const table = url.pathname.split('/').pop();

            let rows = {
                requests: [{ id: itemId }],
                return_requests: [{ id: sourceId, request_id: itemId, return_no: 'RET-1', created_at: '2026-12-01T00:00:00Z' }],
                return_inspection_items: [{ return_item_id: sourceId, return_request_id: sourceId, inspection_id: sourceId, notes: 'Chipped rim' }],
                damage_incidents: [{ id: incidentId, item_id: itemId, source_return_item_id: sourceId, qty_damaged: 200, qty_repaired: 0, qty_disposed: 0, qty_unresolved: 200,
                    unit: 'pcs', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }],
                damage_resolutions: [{ id: sourceId, incident_id: incidentId, item_id: itemId, action: 'repair', quantity: 100, actor_id: sourceId, reason: 'Inspected', created_at: '2026-12-03T00:00:00Z' }],
                chemical_usage_records: [], chemical_usage_revisions: [],
                profiles: [{ id: sourceId, first_name: 'Lab', last_name: 'Staff' }],
            }[table] ?? [];

            // The history cutoff must be applied by the server query before returning any row.
            const cutoff = url.searchParams.get('created_at');

            if (cutoff?.startsWith('lte.')) rows = rows.filter((row) => row.created_at <= cutoff.slice(4));

            const total = rows.length + (incomplete && table === 'return_inspection_items' ? 1 : 0);

            const object = new Headers(init.headers).get('Accept') === 'application/vnd.pgrst.object+json';

            return Response.json(object ? rows[0] ?? null : rows, { headers: { 'Content-Range': `0-${Math.max(0, rows.length - 1)}/${total}` } });
        } },
    });

    const app = express();

    const authenticate = (request, _response, next) => {
        request.auth = { user: { id: sourceId }, profile: { role }, supabase };

        next();
    };

    app.use('/api', createInventoryRouter(authenticate), createBookingsRouter(authenticate));

    const server = await new Promise((resolve) => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });

    context.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));

    return { url: `http://127.0.0.1:${server.address().port}/api`, queries };
}

test('damage reads supply the source return, precise incident version and unresolved quantity', async (context) => {
    const { url, queries } = await fixture(context);

    const response = await fetch(`${url}/admin/inventory/${itemId}/damage?page=1&limit=20`);

    assert.equal(response.status, 200);

    const body = await response.json();

    assert.equal(body.incidents[0].qty_unresolved, 200);

    assert.equal(body.incidents[0].source.return_no, 'RET-1');

    assert.equal(body.incidents[0].notes, 'Chipped rim');

    assert.equal(queries[0].searchParams.get('item_id'), `eq.${itemId}`);
});

test('condition history applies an as-of cutoff to damage resolutions and denies students before reading', async (context) => {
    const { url } = await fixture(context);

    const current = await (await fetch(`${url}/admin/records/${itemId}/conditions`)).json();

    assert.equal(current.resolutions.length, 1);

    const historical = await (await fetch(`${url}/admin/records/${itemId}/conditions?at=2026-12-02T00:00:00Z`)).json();

    assert.equal(historical.resolutions.length, 0);

    const student = await fixture(context, { role: 'student' });

    assert.equal((await fetch(`${student.url}/admin/records/${itemId}/conditions`)).status, 403);

    assert.equal((await fetch(`${student.url}/admin/inventory/${itemId}/damage`)).status, 403);

    assert.equal(student.queries.length, 0);
});

test('incomplete incident sources fail closed rather than offering a repair against partial data', async (context) => {
    const { url } = await fixture(context, { incomplete: true });

    assert.equal((await fetch(`${url}/admin/inventory/${itemId}/damage`)).status, 503);

    assert.equal((await fetch(`${url}/admin/records/${itemId}/conditions`)).status, 503);
});
