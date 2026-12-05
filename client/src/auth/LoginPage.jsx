import { useRef, useState } from 'react'

import { Link, Navigate, useLocation } from 'react-router'

import { useAuth } from './AuthContext.js'

import { hasRecoveryUrlError } from './passwordRecovery.js'

import { resendSignupConfirmation } from './registrationRecovery.js'

import RegistrationRecovery from './RegistrationRecovery.jsx'

import { loginDestination } from './loginDestination.js'

import departmentMark from '../student/booking/assets/department-mark.png'

import './login.css'

export default function LoginPage() {
    const location = useLocation()

    const { profile, session, loading, error, signIn, signOut, retryProfile } = useAuth()

    const [email, setEmail] = useState('')

    const [password, setPassword] = useState('')

    const [submitting, setSubmitting] = useState(false)

    const [failure, setFailure] = useState('')

    const [verificationNeeded, setVerificationNeeded] = useState(false)

    const [confirmationMessage, setConfirmationMessage] = useState('')

    const expiredConfirmation = hasRecoveryUrlError(location)

    const inFlight = useRef(false)

    if (profile) {
        return <Navigate to={loginDestination(profile.role, location.state?.from)} replace />
    }

    async function submit(event) {
        event.preventDefault()

        if (inFlight.current) {
            return
        }

        inFlight.current = true

        setSubmitting(true)

        setFailure('')

        try {
            await signIn(email, password)

            setPassword('')
        } catch (error) {
            setVerificationNeeded(error.code === 'EMAIL_UNVERIFIED')

            setFailure(error.message)
        } finally {
            inFlight.current = false

            setSubmitting(false)
        }
    }

    async function resendConfirmation() {
        if (inFlight.current) return

        inFlight.current = true

        setSubmitting(true)

        setFailure('')

        setConfirmationMessage('')

        try {
            await resendSignupConfirmation(email, window.location.origin)

            setConfirmationMessage('If this address has an unverified account, a new confirmation email has been requested. Check your inbox and spam folder.')
        } catch (error) {
            setFailure(error.message)
        } finally {
            inFlight.current = false

            setSubmitting(false)
        }
    }

    async function switchAccount() {
        setFailure('')

        try {
            await signOut()
        } catch (error) {
            setFailure(error.message)
        }
    }

    return (
        <div className="login-page">
            <header className="login-header">
                <img src={departmentMark} alt="" />
                <strong>Lab Equipment System</strong>
            </header>
            <main className="login-main">
                <section className="login-panel" aria-labelledby="login-title">
                    <h1 id="login-title">Log in</h1>
                    <p className="login-intro">Sign in with your laboratory account.</p>
                    {(failure || (!session && error)) && <p className="login-error" role="alert">{failure || error}</p>}
                    {!session && expiredConfirmation && <p className="login-error" role="alert">This confirmation link is invalid or expired. Enter your UP email below to request a new one.</p>}
                    {confirmationMessage && <p role="status">{confirmationMessage}</p>}
                    {loading ? (
                        <p role="status">Checking your account…</p>
                    ) : session ? (
                        <RegistrationRecovery key={session.user.id} accountError={error}
                            onRetry={retryProfile} onSwitchAccount={switchAccount} />
                    ) : (
                        <form onSubmit={submit} aria-busy={submitting}>
                            <label htmlFor="login-email">Email</label>
                            <input id="login-email" name="email" type="email" autoComplete="username" required
                                value={email} onChange={(event) => setEmail(event.target.value)} disabled={submitting} />
                            <label htmlFor="login-password">Password</label>
                            <input id="login-password" name="password" type="password" autoComplete="current-password" required
                                value={password} onChange={(event) => setPassword(event.target.value)} disabled={submitting} />
                            <p className="login-forgot-password"><Link to="/forgot-password">Forgot password?</Link></p>
                            <button type="submit" disabled={submitting}>{submitting ? 'Logging in…' : 'Log in'}</button>
                            {(expiredConfirmation || verificationNeeded) && (
                                <button type="button" className="login-secondary" disabled={submitting} onClick={resendConfirmation}>Resend confirmation email</button>
                            )}
                        </form>
                    )}
                    <p className="login-help">No account yet? <Link to="/register">Create an account</Link> with your UP email.</p>
                </section>
            </main>
        </div>
    )
}
