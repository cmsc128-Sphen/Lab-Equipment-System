import { getSupabase } from './supabase.js'

export const MIN_PASSWORD_LENGTH = 8

const genericRecoveryError = 'We could not confirm the recovery request. Please try again shortly.'

export function getRecoveryRedirectUrl(origin) {
    let appUrl

    try {
        appUrl = new URL(origin)
    } catch {
        throw new Error('Password recovery is not available on this address.')
    }

    if (!['http:', 'https:'].includes(appUrl.protocol) || appUrl.username || appUrl.password) {
        throw new Error('Password recovery is not available on this address.')
    }

    return new URL('/reset-password', appUrl.origin).href
}

export function validateRecoveryEmail(email) {
    const value = typeof email === 'string' ? email.trim() : ''
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)
        ? ''
        : 'Enter a valid email address.'
}

export function hasRecoveryUrlError(location) {
    const queryParams = new URLSearchParams(location.search)
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''))

    return queryParams.has('error') || queryParams.has('error_code')
        || hashParams.has('error') || hashParams.has('error_code')
}

export function validateNewPassword(password, confirmation) {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
        return 'Use at least 8 characters.'
    }

    if (password !== confirmation) {
        return 'Your passwords do not match.'
    }

    return ''
}

export async function sendPasswordRecovery(email, origin, client = getSupabase()) {
    const validationError = validateRecoveryEmail(email)
    if (validationError) throw new Error(validationError)
    const redirectTo = getRecoveryRedirectUrl(origin)

    try {
        const { error } = await client.auth.resetPasswordForEmail(email.trim().toLowerCase(), { redirectTo })
        if (error) throw error
    } catch {
        throw new Error(genericRecoveryError)
    }
}

export async function setRecoveredPassword(password, confirmation, client = getSupabase()) {
    const validationError = validateNewPassword(password, confirmation)
    if (validationError) throw new Error(validationError)

    let result
    try {
        const { data, error } = await client.auth.getSession()
        if (error || !data?.session) {
            throw new Error('Recovery session missing')
        }
        result = await client.auth.updateUser({ password })
    } catch {
        throw new Error('This reset link has expired or is no longer valid. Request a new link to continue.')
    }

    if (!result || typeof result !== 'object') {
        throw new Error('Unable to update your password. Request a new reset link and try again.')
    }

    if (result.error) {
        const code = result.error.code || result.error.name
        if (['session_not_found', 'refresh_token_not_found', 'invalid_grant', 'otp_expired', 'AuthSessionMissingError'].includes(code)
            || result.error.status === 401) {
            throw new Error('This reset link has expired or is no longer valid. Request a new link to continue.')
        }

        if (code === 'weak_password') {
            throw new Error('Choose a stronger password and try again.')
        }

        throw new Error('Unable to update your password. Request a new reset link and try again.')
    }

    try {
        const { error } = await client.auth.signOut({ scope: 'local' })
        return { signedOut: !error }
    } catch {
        return { signedOut: false }
    }
}
