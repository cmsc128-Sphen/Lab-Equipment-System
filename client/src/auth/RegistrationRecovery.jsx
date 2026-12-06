import { useEffect, useRef, useState } from 'react'

import { completeRegistration, getRegistrationRecovery } from './registrationRecovery.js'

export default function RegistrationRecovery({ accountError, onRetry, onSwitchAccount }) {
    const [state, setState] = useState({ loading: true, identity: null, error: '' })

    const [idNumber, setIdNumber] = useState('')

    const [saving, setSaving] = useState(false)

    const [failure, setFailure] = useState('')

    const [retry, setRetry] = useState(0)

    const inFlight = useRef(false)

    const active = useRef(true)

    const feedback = useRef(null)

    useEffect(() => {
        active.current = true

        const controller = new AbortController()

        getRegistrationRecovery(controller.signal)
            .then((identity) => {
                if (controller.signal.aborted) return

                setState({ loading: false, identity, error: '' })

                setIdNumber(identity?.idNumber ?? '')
            })
            .catch((error) => {
                if (!controller.signal.aborted) setState({ loading: false, identity: null, error: error.message })
            })

        return () => {
            active.current = false

            controller.abort()
        }
    }, [retry])

    useEffect(() => {
        if (failure) feedback.current?.focus()
    }, [failure])

    async function submit(event) {
        event.preventDefault()

        if (inFlight.current) return

        inFlight.current = true

        setSaving(true)

        setFailure('')

        try {
            const status = await completeRegistration(idNumber)

            if (!active.current) return

            if (status === 'id_conflict') {
                setFailure('That ID number is already registered. Check the number you entered. If it is your correct ID, contact lab staff to resolve the identity conflict.')
            } else {
                onRetry()
            }
        } catch (error) {
            if (active.current) setFailure(error.message)
        } finally {
            inFlight.current = false

            if (active.current) setSaving(false)
        }
    }

    function retryAccount() {
        setState({ loading: true, identity: null, error: '' })

        setRetry((value) => value + 1)

        onRetry()
    }

    return (
        <div className="login-account-actions">
            {state.loading ? <p role="status">Checking your registration…</p> : state.identity ? (
                <form onSubmit={submit} aria-busy={saving}>
                    <h2>Finish your registration</h2>
                    <p>{state.identity.status === 'id_conflict'
                        ? 'Your email is verified, but your university ID number is already registered. Check your ID below to continue.'
                        : 'Your email is verified. Confirm your university ID number to finish setting up your student profile.'}</p>
                    <label htmlFor="recovery-id-number">University ID number</label>
                    <input id="recovery-id-number" name="idNumber" value={idNumber} maxLength={50}
                        onChange={(event) => setIdNumber(event.target.value)} disabled={saving} required />
                    {failure && <p className="login-error" role="alert" ref={feedback} tabIndex={-1}>{failure}</p>}
                    <button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save university ID'}</button>
                    <button type="button" className="login-secondary" disabled={saving} onClick={retryAccount}>Retry account check</button>
                </form>
            ) : (
                <>
                    {(state.error || accountError) && <p className="login-error" role="alert">{state.error || accountError}</p>}
                    <button type="button" onClick={retryAccount}>Retry account check</button>
                </>
            )}
            <button type="button" className="login-secondary" onClick={onSwitchAccount} disabled={saving}>Use another account</button>
        </div>
    )
}
