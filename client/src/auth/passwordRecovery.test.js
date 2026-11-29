import assert from 'node:assert/strict'
import test from 'node:test'

import {
    getRecoveryRedirectUrl,
    hasRecoveryUrlError,
    sendPasswordRecovery,
    setRecoveredPassword,
    validateNewPassword,
    validateRecoveryEmail,
} from './passwordRecovery.js'

test('recovery redirects remain on the configured local or deployed frontend origin', () => {
    assert.equal(getRecoveryRedirectUrl('http://localhost:5173'), 'http://localhost:5173/reset-password')
    assert.equal(getRecoveryRedirectUrl('https://lab.example.edu'), 'https://lab.example.edu/reset-password')
    assert.throws(() => getRecoveryRedirectUrl('javascript:alert(1)'), /not available/)
})

test('expired and invalid recovery callback errors are recognized without exposing URL contents', () => {
    assert.equal(hasRecoveryUrlError({ search: '', hash: '#error=access_denied&error_code=otp_expired' }), true)
    assert.equal(hasRecoveryUrlError({ search: '?error=access_denied', hash: '' }), true)
    assert.equal(hasRecoveryUrlError({ search: '', hash: '#access_token=private-token&type=recovery' }), false)
})

test('recovery email validation is local and does not send invalid input', async () => {
    assert.equal(validateRecoveryEmail(' student@example.edu '), '')
    assert.match(validateRecoveryEmail('not-an-email'), /valid email/)

    let calls = 0
    await assert.rejects(sendPasswordRecovery('not-an-email', 'http://localhost:5173', {
        auth: { async resetPasswordForEmail() { calls += 1; return { error: null } } },
    }), /valid email/)
    assert.equal(calls, 0)
})

test('recovery acknowledgement requests use the fixed reset redirect and normalized email', async () => {
    let call
    await sendPasswordRecovery(' Student@Example.edu ', 'https://lab.example.edu', {
        auth: {
            async resetPasswordForEmail(email, options) {
                call = { email, options }
                return { error: null }
            },
        },
    })

    assert.deepEqual(call, {
        email: 'student@example.edu',
        options: { redirectTo: 'https://lab.example.edu/reset-password' },
    })
})

test('recovery provider errors are sanitized without disclosing account existence', async () => {
    await assert.rejects(sendPasswordRecovery('student@example.edu', 'https://lab.example.edu', {
        auth: {
            async resetPasswordForEmail() {
                return { error: { message: 'User does not exist in provider database' } }
            },
        },
    }), {
        message: 'We could not confirm the recovery request. Please try again shortly.',
    })
})

test('new passwords enforce the registration minimum and confirmation', () => {
    assert.match(validateNewPassword('short', 'short'), /at least 8/)
    assert.match(validateNewPassword('long-enough', 'different'), /do not match/)
    assert.equal(validateNewPassword('long-enough', 'long-enough'), '')
})

test('password update clears the local session so the user must sign in again', async () => {
    const calls = []
    const result = await setRecoveredPassword('new-password-123', 'new-password-123', {
        auth: {
            async getSession() {
                return { data: { session: { access_token: 'recovery-session' } }, error: null }
            },
            async updateUser(payload) {
                calls.push(['updateUser', payload])
                return { data: { user: { id: 'user-id' } }, error: null }
            },
            async signOut(options) {
                calls.push(['signOut', options])
                return { error: null }
            },
        },
    })

    assert.deepEqual(calls, [
        ['updateUser', { password: 'new-password-123' }],
        ['signOut', { scope: 'local' }],
    ])
    assert.deepEqual(result, { signedOut: true })
})

test('invalid passwords and missing recovery sessions never attempt an update', async () => {
    let updateCalls = 0
    const client = {
        auth: {
            async getSession() {
                return { data: { session: null }, error: null }
            },
            async updateUser() {
                updateCalls += 1
                return { error: { code: 'otp_expired', status: 401 } }
            },
            async signOut() {
                throw new Error('must not sign out')
            },
        },
    }

    await assert.rejects(setRecoveredPassword('short', 'short', client), /at least 8/)
    await assert.rejects(setRecoveredPassword('long-enough', 'long-enough', client), /expired or is no longer valid/)
    assert.equal(updateCalls, 0)
})

test('expired session errors from the Auth update offer a new recovery link', async () => {
    const client = {
        auth: {
            async getSession() {
                return { data: { session: { access_token: 'expired-session' } }, error: null }
            },
            async updateUser() {
                return { error: { code: 'otp_expired', status: 401 } }
            },
        },
    }

    await assert.rejects(setRecoveredPassword('long-enough', 'long-enough', client), /expired or is no longer valid/)
})
