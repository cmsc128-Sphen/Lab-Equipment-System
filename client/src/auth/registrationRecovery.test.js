import test from 'node:test'

import assert from 'node:assert/strict'

import { completeRegistration, getRegistrationRecovery, resendSignupConfirmation } from './registrationRecovery.js'

function rpcClient(result) {
    const calls = []

    return {
        calls,
        rpc(name, args) {
            calls.push({ name, args })

            return { async abortSignal() { return result } }
        },
    }
}

test('registration recovery reads only the signed-in account and rejects malformed provider responses', async () => {
    const client = rpcClient({ data: { status: 'id_conflict', idNumber: '2026-00001' } })

    assert.deepEqual(await getRegistrationRecovery(undefined, client), { status: 'id_conflict', idNumber: '2026-00001' })

    assert.deepEqual(client.calls, [{ name: 'registration_recovery', args: undefined }])

    assert.equal(await getRegistrationRecovery(undefined, rpcClient({ data: null })), null)

    await assert.rejects(getRegistrationRecovery(undefined, rpcClient({ data: { status: 'id_conflict' } })), /Unable to finish registration/)
})

test('verified ID corrections normalize only the ID and accept a harmless completed replay', async () => {
    for (const status of ['complete', 'id_conflict']) {
        const client = rpcClient({ data: { status } })

        assert.equal(await completeRegistration(' 2026-00001 ', client), status)

        assert.deepEqual(client.calls, [{ name: 'complete_registration', args: { p_id_number: '2026-00001' } }])
    }

    const client = rpcClient({ data: { status: 'complete' } })

    for (const invalid of ['', ' ', '~pending~reserved', 'x'.repeat(51)]) {
        await assert.rejects(completeRegistration(invalid, client), /university ID/)
    }

    assert.deepEqual(client.calls, [])
})

test('recovery errors do not disclose another account or private database details', async () => {
    const client = rpcClient({ error: { message: 'Private constraint or connection information' } })

    await assert.rejects(completeRegistration('2026-00001', client), {
        message: 'Unable to finish registration right now. Retry the account check, or try again with the same ID number.',
    })

    await assert.rejects(getRegistrationRecovery(undefined, rpcClient({ error: { message: 'REGISTRATION_FORBIDDEN' } })),
        /Sign in with your verified UP email/)
})

test('expired signup confirmations can be resent only to a normalized UP email and local login redirect', async () => {
    const calls = []

    const client = { auth: { async resend(body) { calls.push(body); return { error: null } } } }

    await resendSignupConfirmation(' Student@UP.edu.ph ', 'https://les.example.com/anything', client)

    assert.deepEqual(calls, [{ type: 'signup', email: 'student@up.edu.ph', options: { emailRedirectTo: 'https://les.example.com/login' } }])

    await assert.rejects(resendSignupConfirmation('student@gmail.com', 'https://les.example.com', client), /@up.edu.ph/)

    assert.equal(calls.length, 1)

    await assert.rejects(resendSignupConfirmation('student@up.edu.ph', 'https://user:password@les.example.com', client), /not available/)

    await assert.rejects(resendSignupConfirmation('student@up.edu.ph', 'https://les.example.com', {
        auth: { async resend() { return { error: { message: 'Private Auth information' } } } },
    }), /Unable to request a confirmation email/)
})
