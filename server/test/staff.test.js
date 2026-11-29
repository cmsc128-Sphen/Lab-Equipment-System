const test = require('node:test');

const assert = require('node:assert/strict');

const express = require('express');

const { createStaffRouter } = require('../staff');

async function fixture(context, options = {}) {
    const calls = [];

    const app = express();

    app.use(express.json());

    app.use('/api', createStaffRouter((request, _response, next) => {
        request.auth = {
            user: { id: 'staff-id' },
            profile: { role: options.role ?? 'admin' },
            supabase: {
                rpc(name, args) {
                    calls.push({ name, args });

                    return { abortSignal: async () => ({
                        data: options.result ?? { profileId: 'staff-id', isOnDuty: args.p_is_on_duty,
                            assignedNotifications: 2, releasedNotifications: 0 },
                        error: options.error,
                    }) };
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

    async function patch(body) {
        return fetch(`http://127.0.0.1:${server.address().port}/api/staff/me/duty`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
    }

    return { patch, calls };
}

test('admins and lab aides save explicit own-account duty values', async (context) => {
    for (const role of ['admin', 'lab_aid']) {
        const { patch, calls } = await fixture(context, { role });

        // An explicit false must remain false, including repeated requests.
        for (const isOnDuty of [true, false, false]) {
            const response = await patch({ isOnDuty });

            assert.equal(response.status, 200);
            assert.equal((await response.json()).isOnDuty, isOnDuty);
        }

        assert.deepEqual(calls.map((call) => call.args), [
            { p_is_on_duty: true }, { p_is_on_duty: false }, { p_is_on_duty: false },
        ]);
        assert.ok(calls.every((call) => call.name === 'set_staff_duty'));
    }
});

test('students cannot change duty and malformed bodies never reach the database', async (context) => {
    const student = await fixture(context, { role: 'student' });

    assert.equal((await student.patch({ isOnDuty: true })).status, 403);
    assert.equal(student.calls.length, 0);

    const staff = await fixture(context);

    for (const body of [{}, { isOnDuty: 'true' }, { isOnDuty: true, profileId: 'another-user' }]) {
        assert.equal((await staff.patch(body)).status, 400);
    }

    assert.equal(staff.calls.length, 0);
});

test('database rejection is forbidden and unknown results do not expose provider details', async (context) => {
    const forbidden = await fixture(context, { error: { message: 'DUTY_FORBIDDEN' } });

    assert.equal((await forbidden.patch({ isOnDuty: true })).status, 403);

    for (const options of [
        { error: { message: 'Private provider details' } },
        { result: { profileId: 'another-user', isOnDuty: true, assignedNotifications: 0, releasedNotifications: 0 } },
        { result: { profileId: 'staff-id', isOnDuty: false, assignedNotifications: 0, releasedNotifications: 0 } },
    ]) {
        const { patch } = await fixture(context, options);
        const response = await patch({ isOnDuty: true });

        assert.equal(response.status, 503);
        assert.doesNotMatch(await response.text(), /Private provider details/);
    }
});
