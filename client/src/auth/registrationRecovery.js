import { getSupabase } from './supabase.js'

function registrationFailure(error) {
    if (error?.message === 'REGISTRATION_FORBIDDEN' || error?.code === 'PGRST301') {
        return new Error('Sign in with your verified UP email to finish registration.')
    }

    return new Error('Unable to finish registration right now. Retry the account check, or try again with the same ID number.')
}

export async function getRegistrationRecovery(signal, client = getSupabase()) {
    const timeout = AbortSignal.timeout(15000)

    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout

    try {
        const { data, error } = await client.rpc('registration_recovery').abortSignal(requestSignal)

        if (error) throw error

        if (data === null) return null

        if (!['id_conflict', 'needs_completion'].includes(data?.status) || typeof data.idNumber !== 'string') throw registrationFailure()

        return { status: data.status, idNumber: data.idNumber }
    } catch (error) {
        throw registrationFailure(error)
    }
}

export async function completeRegistration(idNumber, client = getSupabase()) {
    const trimmed = idNumber.trim()

    if (!trimmed || trimmed.length > 50 || /^~pending~/i.test(trimmed)) {
        throw new Error('Enter your university ID number using 50 characters or fewer.')
    }

    // INFO before the verified own-account RPC; identity values and tokens are never logged.
    console.log('[INFO] registration.complete_started')

    try {
        const { data, error } = await client.rpc('complete_registration', { p_id_number: trimmed })
            .abortSignal(AbortSignal.timeout(15000))

        if (error) throw error

        if (!['complete', 'id_conflict'].includes(data?.status)) throw registrationFailure()

        // INFO after a definitive result; status describes provisioning, not email delivery.
        console.log(`[INFO] registration.complete_finished status=${data.status}`)

        return data.status
    } catch (error) {
        // WARN for unavailable confirmation; retry cannot transfer an already provisioned identity.
        console.warn('[WARN] registration.complete_failed nextAction=retry_same_identity')

        throw registrationFailure(error)
    }
}


export async function resendSignupConfirmation(email, origin, client = getSupabase()) {
    const address = typeof email === 'string' ? email.trim().toLowerCase() : ''

    if (!/^[^@\s]+@up\.edu\.ph$/.test(address)) throw new Error('Enter your @up.edu.ph email address first.')

    const redirect = new URL('/login', origin)

    if (!['http:', 'https:'].includes(redirect.protocol) || redirect.username || redirect.password) {
        throw new Error('Confirmation is not available on this address.')
    }

    // INFO before requesting another signup confirmation; never log the email or callback URL.
    console.log('[INFO] registration.confirmation_requested')

    try {
        const { error } = await client.auth.resend({
            type: 'signup', email: address, options: { emailRedirectTo: redirect.href },
        })

        if (error) throw error

        // INFO after Auth accepts the request; acceptance does not establish inbox delivery.
        console.log('[INFO] registration.confirmation_acknowledged delivery=not_confirmed')
    } catch {
        // WARN when Auth rejects or cannot confirm the request; retry is bounded by provider limits.
        console.warn('[WARN] registration.confirmation_failed nextAction=wait_then_retry')

        throw new Error('Unable to request a confirmation email. Wait a moment, then try again.')
    }
}
