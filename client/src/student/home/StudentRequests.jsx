import { useEffect, useRef, useState } from 'react'

import { Link, useNavigate, useParams } from 'react-router'

import { useAuth } from '../../auth/AuthContext.js'

import { getIdToken } from '../../auth/getIdToken.js'
import { createStudentRequestClient, formatStudentDate } from '../../services/studentRequests.js'
import { manilaToday } from '../booking/booking.js'
import './studentHome.css'

import './myRequests.css'

import StudentRequestList from './StudentRequestList.jsx'

import RequestLifecycleDetails from './RequestLifecycleDetails.jsx'

const requestClient = createStudentRequestClient({ getAccessToken: getIdToken })

function StatusBadge({ statusKey, label }) {
    return <span className={`student-request-status ${statusKey}`}>{label}</span>
}

function RequestDetail({ requestId }) {
    const { signOut } = useAuth()

    const navigate = useNavigate()

    const [result, setResult] = useState(null)

    const [refresh, setRefresh] = useState(0)

    const [confirming, setConfirming] = useState(false)
    const [reason, setReason] = useState('')
    const [cancelling, setCancelling] = useState(false)
    const [cancellationFeedback, setCancellationFeedback] = useState(null)
    const cancelTrigger = useRef(null)
    const confirmHeading = useRef(null)
    const feedback = useRef(null)
    const restoreCancelFocus = useRef(false)

    const currentResult = result?.id === requestId && result.version === refresh ? result : null

    const request = currentResult?.request ?? null

    const error = currentResult?.error ?? ''

    const loading = currentResult === null

    const refreshRequired = cancellationFeedback?.code === 'CANCEL_UNAVAILABLE'

    useEffect(() => {
        const controller = new AbortController()

        requestClient.loadActivityDetail(requestId, { signal: controller.signal })
            .then((detail) => {
                if (!controller.signal.aborted) setResult({ id: requestId, version: refresh, request: detail, error: '' })
            })
            .catch((loadError) => {
                if (!controller.signal.aborted) setResult({ id: requestId, version: refresh, request: null, error: loadError.message, code: loadError.code })
            })

        return () => controller.abort()
    }, [requestId, refresh])

    useEffect(() => {
        if (confirming) {
            confirmHeading.current?.focus()
        } else if (restoreCancelFocus.current) {
            restoreCancelFocus.current = false
            cancelTrigger.current?.focus()
        }
    }, [confirming])

    useEffect(() => {
        if (!loading && cancellationFeedback) feedback.current?.focus()
    }, [cancellationFeedback, loading])

    function refreshRequest() {
        setCancellationFeedback(null)
        setRefresh((value) => value + 1)
    }

    function keepRequest() {
        restoreCancelFocus.current = true
        setConfirming(false)
        setReason('')
        if (!refreshRequired) setCancellationFeedback(null)
    }

    async function cancelRequest(event) {
        event.preventDefault()
        if (cancelling || refreshRequired) return

        setCancelling(true)
        setCancellationFeedback(null)

        try {
            await requestClient.cancel(request.id, { expectedUpdatedAt: request.updatedAt, reason })
            setConfirming(false)
            setReason('')
            setCancellationFeedback({ message: 'Request cancelled.', role: 'status' })
            setRefresh((value) => value + 1)
        } catch (error) {
            setCancellationFeedback({ message: error.message, code: error.code, role: 'alert' })
            if (['BOOKING_NOT_CANCELLABLE', 'BOOKING_CONFLICT'].includes(error.code)) {
                setRefresh((value) => value + 1)
            }
        } finally {
            setCancelling(false)
        }
    }

    async function signInAgain() {
        try {
            await signOut({ reauthenticate: true })

            navigate('/login', { state: { from: `/student/requests/${requestId}` }, replace: true })
        } catch {
            setResult((current) => ({ ...current, error: 'Unable to sign out. Please try again.' }))
        }
    }

    if (loading) return <main className="student-dashboard student-my-requests"><p role="status">Loading request details…</p></main>

    return (
        <main className="student-dashboard student-my-requests">
            <Link className="student-back-home" to="/student/requests">‹ Back to My requests</Link>
            {cancellationFeedback && (
                <div>
                    <p
                        id="request-cancellation-feedback"
                        className={cancellationFeedback.role === 'alert' ? 'student-dashboard-error' : 'student-receipt-notice'}
                        role={cancellationFeedback.role}
                        ref={feedback}
                        tabIndex={-1}
                    >{cancellationFeedback.message}</p>
                    {refreshRequired && (
                        <button className="student-secondary-link" type="button" onClick={refreshRequest} aria-describedby="request-cancellation-feedback">
                            Refresh request
                        </button>
                    )}
                </div>
            )}
            {error && (
                <div>
                    <p className="student-dashboard-error" role="alert">{error}</p>
                    {currentResult.code === 'BOOKING_NOT_FOUND' && <p>Check the link and sign in with the account that submitted this request.</p>}
                    {currentResult.code === 'UNAUTHENTICATED'
                        ? <button className="student-secondary-link" type="button" onClick={signInAgain}>Sign in again</button>
                        : currentResult.code !== 'BOOKING_NOT_FOUND' && <button className="student-secondary-link" type="button" onClick={() => setRefresh((value) => value + 1)}>Try again</button>}
                </div>
            )}
            {request && (
                <>
                    <div className="student-dashboard-heading">
                        <h1>Request {request.reference}</h1>
                        <p>{request.subject}</p>
                    </div>
                    <>{request.activity ? <RequestLifecycleDetails request={request} onRefresh={refreshRequest} /> : <section className="student-dashboard-panel student-request-detail">
                        <div className="student-request-detail-heading">
                            <h2>Request details</h2>
                            {!refreshRequired && <button className="student-secondary-link" type="button" disabled={cancelling} onClick={refreshRequest}>Refresh request</button>}
                            {request.statusKey === 'pending' && <Link className="student-secondary-link" to={`/student/requests/${encodeURIComponent(request.id)}/edit`}>Edit request</Link>}
                            {request.statusKey === 'pending' && !confirming && (
                                <button className="student-secondary-link student-cancel-button" type="button" ref={cancelTrigger} onClick={() => setConfirming(true)}>
                                    Cancel request
                                </button>
                            )}
                            <StatusBadge statusKey={request.statusKey} label={request.status} />
                        </div>
                        {request.statusKey === 'pending' && confirming && (
                            <section className="student-cancel-confirmation" aria-labelledby="request-cancellation-title">
                                <h3 id="request-cancellation-title" ref={confirmHeading} tabIndex={-1}>Cancel request {request.reference}?</h3>
                                <p>Lab staff won't review it. This can't be undone.</p>
                                <form onSubmit={cancelRequest}>
                                    <label htmlFor="request-cancellation-reason">Reason (optional)</label>
                                    <textarea id="request-cancellation-reason" className="student-filter-input" rows={3} maxLength={2000}
                                        value={reason} onChange={(event) => setReason(event.target.value)} disabled={cancelling} />
                                    <div className="student-cancel-actions">
                                        <button className="student-secondary-link student-cancel-button" type="submit" disabled={cancelling || refreshRequired}>
                                            {cancelling ? 'Cancelling…' : 'Cancel request'}
                                        </button>
                                        <button className="student-secondary-link" type="button" disabled={cancelling} onClick={keepRequest}>Keep request</button>
                                    </div>
                                </form>
                            </section>
                        )}
                        {request.statusKey === 'cancelled' && request.cancellation && (
                            <div className="student-receipt-notice">
                                <p>{request.cancellation.kind === 'expired'
                                    ? `Expired on ${formatStudentDate(manilaToday(new Date(request.cancellation.at)))} because it wasn't picked up by ${formatStudentDate(request.borrowDate)}.`
                                    : `Cancelled by ${request.cancellation.byOwner ? 'you' : 'lab staff'} on ${formatStudentDate(manilaToday(new Date(request.cancellation.at)))}.`}</p>
                                {request.cancellation.reason && <p className="student-cancellation-reason">Reason: {request.cancellation.reason}</p>}
                            </div>
                        )}
                        {request.statusKey === 'approved' && <p className="student-receipt-notice">Approved. Please wait for a ready-for-pickup notification before collecting your items.</p>}
                        {request.statusKey === 'ready' && (
                            <div className="student-receipt-notice">
                                <p>Your items are ready for pickup from the laboratory.</p>
                                {request.pickupInstructions && <><h3>Collection instructions</h3><p className="student-collection-instructions">{request.pickupInstructions}</p></>}
                            </div>
                        )}
                        <dl className="student-request-fields">
                            <div><dt>Pickup date</dt><dd>{formatStudentDate(request.borrowDate)}</dd></div>
                            <div><dt>Expected return</dt><dd>{formatStudentDate(request.returnDate)}</dd></div>
                            <div><dt>Submitted</dt><dd>{formatStudentDate(request.createdAt.slice(0, 10))}</dd></div>
                            <div><dt>Purpose</dt><dd>{request.purpose}</dd></div>
                            {request.staffNotes && <div><dt>Staff notes</dt><dd>{request.staffNotes}</dd></div>}
                            {request.denialReason && <div><dt>Decision note</dt><dd>{request.denialReason}</dd></div>}
                        </dl>
                        <h3>Requested items</h3>
                        <div className="student-request-table-wrap">
                            <table className="student-request-table">
                                <thead><tr><th scope="col">Item</th><th scope="col">Requested</th><th scope="col">Approved</th><th scope="col">Unit</th></tr></thead>
                                <tbody>
                                    {request.items.map((item) => (
                                        <tr key={item.id}>
                                            <td><strong>{item.name}</strong>{item.remark && <span>{item.remark}</span>}</td>
                                            <td>{item.requested}</td>
                                            <td>{['pending', 'denied', 'cancelled'].includes(request.statusKey) ? '—' : item.approved > 0 ? item.approved : 'Not allocated'}</td>
                                            <td>{item.unit}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </section>}</>
                </>
            )}
        </main>
    )
}

export default function StudentRequests() {
    const { requestId } = useParams()

    const { profile, session } = useAuth()

    return requestId
        ? <RequestDetail key={`${profile.id}:${requestId}:${session?.access_token}`} requestId={requestId} />
        : <main className="student-dashboard student-my-requests"><StudentRequestList key={`${profile.id}:${session?.access_token}`} /></main>
}
