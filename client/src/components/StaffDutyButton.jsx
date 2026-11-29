import { useEffect, useRef, useState } from 'react'

import { useAuth } from '../auth/AuthContext.js'

export default function StaffDutyButton({ profile }) {
    const { setDuty } = useAuth()

    const [saving, setSaving] = useState(false)

    const [failure, setFailure] = useState('')

    const pendingRequest = useRef(null)

    useEffect(() => () => pendingRequest.current?.abort(), [])

    async function changeDuty() {
        if (pendingRequest.current || failure) {
            return
        }

        const controller = new AbortController()

        pendingRequest.current = controller

        setSaving(true)

        try {
            await setDuty(!profile.is_on_duty, controller.signal)
        } catch (error) {
            if (!controller.signal.aborted) {
                setFailure(error.message)
            }
        } finally {
            if (!controller.signal.aborted) {
                pendingRequest.current = null

                setSaving(false)
            }
        }
    }

    const dutyKnown = typeof profile.is_on_duty === 'boolean'

    return (
        <div className="staff-duty-control">
            <button
                type="button"
                role="switch"
                aria-label="Staff duty"
                aria-checked={profile.is_on_duty === true}
                aria-busy={saving}
                className={`staff-duty-button ${profile.is_on_duty ? 'is-on-duty' : ''}`}
                disabled={saving || Boolean(failure) || !dutyKnown}
                onClick={changeDuty}
            >
                <span className="staff-duty-indicator" aria-hidden="true" />
                {saving ? 'Saving…' : !dutyKnown ? 'Duty unavailable' : profile.is_on_duty ? 'On duty' : 'Off duty'}
            </button>
            {failure && (
                <div className="staff-duty-error" role="alert">
                    <span>{failure}</span>
                    <button type="button" onClick={() => window.location.reload()}>Refresh</button>
                </div>
            )}
        </div>
    )
}
