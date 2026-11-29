import test from 'node:test'

import assert from 'node:assert/strict'

import { updateStaffDuty } from './staffDuty.js'

const account = { accessToken: 'test-token', profileId: 'staff-id', isOnDuty: false }

const saved = { profileId: 'staff-id', isOnDuty: false, assignedNotifications: 0, releasedNotifications: 2 }

test('duty update sends only the explicit desired value with the captured session', async () => {
    const result = await updateStaffDuty({ ...account, fetchImpl: async (url, options) => {
        assert.equal(url, '/api/staff/me/duty')
        assert.equal(options.method, 'PATCH')
        assert.equal(options.headers.Authorization, 'Bearer test-token')
        assert.deepEqual(JSON.parse(options.body), { isOnDuty: false })

        return Response.json(saved)
    } })

    assert.deepEqual(result, saved)
})

test('missing sessions and invalid duty values are rejected before a request', async () => {
    const fetchImpl = () => assert.fail('No request should be sent')

    await assert.rejects(updateStaffDuty({ ...account, accessToken: '', fetchImpl }), /Sign in again/)
    await assert.rejects(updateStaffDuty({ ...account, isOnDuty: 'false', fetchImpl }), /Choose On duty/)
})

test('uncertain responses and another account response cannot confirm a duty change', async () => {
    for (const result of [null, { ...saved, profileId: 'other' }, { ...saved, isOnDuty: true },
        { ...saved, assignedNotifications: -1 }]) {
        await assert.rejects(updateStaffDuty({ ...account, fetchImpl: async () => Response.json(result) }), /invalid duty status/)
    }

    await assert.rejects(updateStaffDuty({ ...account, fetchImpl: async () => {
        throw new Error('Connection lost')
    } }), /Refresh before changing/)

    await assert.rejects(updateStaffDuty({ ...account, fetchImpl: async () => new Response('', { status: 503 }) }), /Refresh and try again/)
})
