import test from 'node:test'

import assert from 'node:assert/strict'

import { loginDestination } from './loginDestination.js'

test('students return to their request link after sign-in while staff keep their own landing page', () => {
    const receipt = '/student/requests/94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc'

    assert.equal(loginDestination('student', receipt), receipt)

    assert.equal(loginDestination('student', '/student/requests'), '/student/requests')

    assert.equal(loginDestination('student', '/student/home'), '/student/home')

    assert.equal(loginDestination('admin', receipt), '/inventory/admin')

    assert.equal(loginDestination('lab_aid', receipt), '/inventory/admin')
})

test('untrusted redirect destinations cannot leave the app or bypass role routing', () => {
    for (const destination of ['https://evil.example', '//evil.example', '/admin/bookings',
        '/student/requests/not-an-id', '/student/booking?redirect=https://evil.example', null, {}]) {
        assert.equal(loginDestination('student', destination), '/student/home')
    }
})
