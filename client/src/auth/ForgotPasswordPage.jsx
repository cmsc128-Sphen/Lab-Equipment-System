import { useRef, useState } from 'react'

import { Link } from 'react-router'

import { sendPasswordRecovery } from './passwordRecovery.js'

import departmentMark from '../student/booking/assets/department-mark.png'

import './login.css'

export default function ForgotPasswordPage() {
    const [email, setEmail] = useState('')
    const [failure, setFailure] = useState('')
    const [submitted, setSubmitted] = useState(false)
    const [submitting, setSubmitting] = useState(false)
    const inFlight = useRef(false)
    const feedback = useRef(null)

    async function submit(event) {
        event.preventDefault()
        if (inFlight.current) return

        setFailure('')
        inFlight.current = true
        setSubmitting(true)

        try {
            await sendPasswordRecovery(email, window.location.origin)
            setEmail('')
            setSubmitted(true)
            requestAnimationFrame(() => feedback.current?.focus())
        } catch (error) {
            setFailure(error.message)
        } finally {
            inFlight.current = false
            setSubmitting(false)
        }
    }

    return (
        <div className="login-page">
            <header className="login-header">
                <img src={departmentMark} alt="" />
                <strong>Lab Equipment System</strong>
            </header>
            <main className="login-main">
                <section className="login-panel" aria-labelledby="forgot-password-title">
                    <h1 id="forgot-password-title">Forgot password</h1>
                    <p className="login-intro">Enter the email address associated with your account.</p>
                    {failure && <p className="login-error" role="alert">{failure}</p>}
                    {submitted ? (
                        <div className="register-success" role="status" tabIndex={-1} ref={feedback}>
                            <h2>Check your email</h2>
                            <p>If an account exists for that address, recovery instructions will be sent. Follow the link in the email to choose a new password.</p>
                            <p>If you do not receive an email, check your spam folder or try again.</p>
                            <button type="button" className="login-secondary" onClick={() => setSubmitted(false)}>Try another address</button>
                        </div>
                    ) : (
                        <form onSubmit={submit} aria-busy={submitting}>
                            <label htmlFor="recovery-email">Email</label>
                            <input
                                id="recovery-email"
                                name="email"
                                type="email"
                                autoComplete="email"
                                maxLength={254}
                                required
                                value={email}
                                onChange={(event) => setEmail(event.target.value)}
                                disabled={submitting}
                            />
                            <button type="submit" disabled={submitting}>
                                {submitting ? 'Sending…' : 'Send recovery link'}
                            </button>
                        </form>
                    )}
                    <p className="login-help"><Link to="/login">Back to log in</Link></p>
                </section>
            </main>
        </div>
    )
}
