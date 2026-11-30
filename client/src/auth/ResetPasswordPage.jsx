import { useEffect, useRef, useState } from 'react'

import { Link, useNavigate } from 'react-router'

import { getSupabase } from './supabase.js'
import { hasRecoveryUrlError, setRecoveredPassword } from './passwordRecovery.js'
import { useAuth } from './AuthContext.js'

import departmentMark from '../student/booking/assets/department-mark.png'

import './login.css'

export default function ResetPasswordPage() {
    const [invalidCallback] = useState(() => hasRecoveryUrlError(window.location))

    const [access, setAccess] = useState(invalidCallback ? 'invalid' : 'checking')

    const [password, setPassword] = useState('')

    const [confirmation, setConfirmation] = useState('')

    const [failure, setFailure] = useState('')

    const [success, setSuccess] = useState(false)

    const [signedOut, setSignedOut] = useState(false)

    const [submitting, setSubmitting] = useState(false)

    const inFlight = useRef(false)

    const navigate = useNavigate()

    const { signOut } = useAuth()

    useEffect(() => {
        // An ordinary login session cannot override an explicitly rejected reset link.
        // Keep the callback error in the URL so refreshing cannot bypass it either.
        if (invalidCallback) {
            return
        }

        let active = true

        let subscription

        try {
            const supabase = getSupabase()

            const listener = supabase.auth.onAuthStateChange((_event, session) => {
                if (active) setAccess(session ? 'ready' : 'invalid')
            })

            subscription = listener.data.subscription

            supabase.auth.getSession()
                .then(({ data, error }) => {
                    if (active) setAccess(!error && data.session ? 'ready' : 'invalid')
                })
                .catch(() => {
                    if (active) setAccess('invalid')
                })
        } catch {
            queueMicrotask(() => {
                if (active) setAccess('unavailable')
            })
        }

        return () => {
            active = false

            subscription?.unsubscribe()
        }
    }, [invalidCallback])

    async function submit(event) {
        event.preventDefault()
        if (inFlight.current) return

        setFailure('')
        inFlight.current = true
        setSubmitting(true)

        try {
            const result = await setRecoveredPassword(password, confirmation)
            setPassword('')
            setConfirmation('')
            setSignedOut(result.signedOut)
            setSuccess(true)
        } catch (error) {
            setPassword('')
            setConfirmation('')
            setFailure(error.message)
            if (error.message.includes('expired or is no longer valid')) setAccess('invalid')
        } finally {
            inFlight.current = false
            setSubmitting(false)
        }
    }

    async function signOutForLogin() {
        if (inFlight.current) {
            return
        }

        setFailure('')

        inFlight.current = true

        setSubmitting(true)

        try {
            await signOut()

            navigate('/login', { replace: true })
        } catch (error) {
            setFailure(error.message)
        } finally {
            inFlight.current = false

            setSubmitting(false)
        }
    }

    let statusContent
    if (access === 'checking') {
        statusContent = <p role="status">Checking your reset link…</p>
    } else if (access === 'unavailable') {
        statusContent = <p className="login-error" role="alert">Password reset is temporarily unavailable. Try again shortly.</p>
    } else if (success) {
        statusContent = (
            <div className="register-success" role="status">
                <h2>Password updated</h2>
                <p>Your password has been changed. Sign in with your new password to continue.</p>
                {failure && <p className="login-error" role="alert">{failure}</p>}
                {signedOut
                    ? <Link to="/login">Continue to log in</Link>
                    : <button type="button" onClick={signOutForLogin} disabled={submitting}>
                        {submitting ? 'Signing out…' : 'Sign out and log in'}
                    </button>}
            </div>
        )
    } else if (access !== 'ready') {
        statusContent = (
            <div className="register-success" role="status">
                <h2>Reset link expired or invalid</h2>
                <p>This link cannot be used to change your password. Request a new recovery link to continue.</p>
                <Link to="/forgot-password">Request a new link</Link>
            </div>
        )
    } else {
        statusContent = (
            <form onSubmit={submit} aria-busy={submitting}>
                {failure && <p className="login-error" role="alert">{failure}</p>}
                <label htmlFor="new-password">New password</label>
                <input
                    id="new-password"
                    name="password"
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    maxLength={128}
                    required
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    disabled={submitting}
                />
                <small className="auth-password-hint">Use at least 8 characters.</small>
                <label htmlFor="confirm-new-password">Confirm new password</label>
                <input
                    id="confirm-new-password"
                    name="confirmation"
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    maxLength={128}
                    required
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                    disabled={submitting}
                />
                <button type="submit" disabled={submitting}>
                    {submitting ? 'Updating password…' : 'Update password'}
                </button>
            </form>
        )
    }

    return (
        <div className="login-page">
            <header className="login-header">
                <img src={departmentMark} alt="" />
                <strong>Lab Equipment System</strong>
            </header>
            <main className="login-main">
                <section className="login-panel" aria-labelledby="reset-password-title">
                    <h1 id="reset-password-title">Reset password</h1>
                    <p className="login-intro">Choose a new password for your account.</p>
                    {statusContent}
                    {!success && <p className="login-help"><Link to="/login">Back to log in</Link></p>}
                </section>
            </main>
        </div>
    )
}
