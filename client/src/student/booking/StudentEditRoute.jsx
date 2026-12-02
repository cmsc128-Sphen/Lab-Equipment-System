import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { useAuth } from '../../auth/AuthContext.js'
import { getIdToken } from '../../auth/getIdToken.js'
import { toBookingItem } from '../../data/inventoryClient.js'
import { getItems } from '../../data/items.js'
import { createRequestSubmitter } from '../../services/bookingRequests.js'
import { createStudentRequestClient, formatStudentDate } from '../../services/studentRequests.js'
import { clearBookingEdit, readBookingEdit, writeBookingEdit } from '../inventoryCart.js'
import BookingPage from './BookingPage.jsx'
import { purposes, sameBookingContent } from './booking.js'

const requestClient = createStudentRequestClient({ getAccessToken: getIdToken })

function requestPath(id) {
    return `/student/requests/${encodeURIComponent(id)}`
}

function editForm({ subject, purpose, borrowDate, returnDate }) {
    const preset = purpose !== 'Other' && purposes.includes(purpose)
    return { subject, purpose: preset ? purpose : 'Other', purposeOther: preset ? '' : purpose, borrowDate, returnDate }
}

function revisionPayload(payload, expectedUpdatedAt) {
    if (payload.expectedUpdatedAt !== undefined) return payload

    const { submissionKey: operationId, subject, purpose, borrowDate, returnDate, items } = payload
    return { operationId, expectedUpdatedAt, subject, purpose, borrowDate, returnDate, items }
}

function storedEdit(userId) {
    try {
        return { edit: readBookingEdit(userId), error: '' }
    } catch (error) {
        return { edit: null, error: error.message }
    }
}

function SavedVersion({ request }) {
    return (
        <section className="booking-feedback is-success" role="status" aria-labelledby="saved-version-title">
            <h2 id="saved-version-title">Saved version</h2>
            <dl className="student-request-fields">
                <div><dt>Status</dt><dd>{request.status}</dd></div>
                <div><dt>Subject</dt><dd>{request.subject}</dd></div>
                <div><dt>Purpose</dt><dd>{request.purpose}</dd></div>
                <div><dt>Borrowing date</dt><dd>{formatStudentDate(request.borrowDate)}</dd></div>
                <div><dt>Return date</dt><dd>{formatStudentDate(request.returnDate)}</dd></div>
            </dl>
            <h3>Requested items</h3>
            <ul>{request.items.map((item) => <li key={item.id}>{item.name} · {item.requested} {item.unit}</li>)}</ul>
        </section>
    )
}

export default function StudentEditRoute() {
    const { profile, signOut } = useAuth()
    const { requestId } = useParams()

    return <StudentEditContent key={`${profile.id}:${requestId}`} profile={profile} signOut={signOut} requestId={requestId} />
}

function StudentEditContent({ profile, signOut, requestId }) {
    const navigate = useNavigate()
    const userId = profile.id
    const path = requestPath(requestId)
    const [stored, setStored] = useState(() => storedEdit(userId))
    const [session, setSession] = useState(null)
    const [refresh, setRefresh] = useState({})
    const [loadError, setLoadError] = useState(null)
    const [savedVersion, setSavedVersion] = useState(null)
    const [inventory, setInventory] = useState([])
    const [inventoryStatus, setInventoryStatus] = useState('loading')
    const [inventoryNote, setInventoryNote] = useState('Loading inventory…')
    const [inventoryVersion, setInventoryVersion] = useState(0)
    const latestItems = useRef([])
    const currentRequest = useRef(null)
    const expectedUpdatedAt = useRef(null)
    const persistedAttempt = useRef(stored.edit?.requestId === requestId ? stored.edit.attempt : null)
    const conflict = useRef(null)
    const feedback = useRef(null)
    const back = useRef(null)

    const otherEdit = stored.edit && stored.edit.requestId !== requestId ? stored.edit : null
    const notEditable = session && !session.savedForm.attempt && session.request.statusKey !== 'pending'
    const blockingFeedback = loadError || otherEdit || stored.error || notEditable
    const PageRegion = session && !notEditable ? 'div' : 'main'

    useEffect(() => {
        if (blockingFeedback) feedback.current?.focus()
    }, [blockingFeedback])

    useEffect(() => {
        if (stored.error || otherEdit) return

        const controller = new AbortController()

        requestClient.loadDetail(requestId, { signal: controller.signal })
            .then((request) => {
                if (controller.signal.aborted) return

                currentRequest.current = request
                if (refresh.conflict) {
                    if (refresh.conflict.code === 'BOOKING_EDIT_STALE') {
                        expectedUpdatedAt.current = request.updatedAt
                        if (request.statusKey === 'pending') conflict.current = null
                    }
                    setSavedVersion(request)
                } else {
                    const { edit } = stored
                    expectedUpdatedAt.current = edit?.expectedUpdatedAt ?? request.updatedAt
                    setSession({
                        request,
                        savedForm: {
                            form: editForm(edit?.attempt ?? request),
                            submissionKey: edit?.operationId ?? crypto.randomUUID(),
                            attempt: edit?.attempt ?? null,
                        },
                        items: edit?.items ?? request.items.map((line) => ({
                            id: line.itemId, name: line.name, unit: line.unit, quantity: String(line.quantity / 100),
                        })),
                    })
                }
                setLoadError(null)
            })
            .catch((error) => {
                if (!controller.signal.aborted) setLoadError(error)
            })

        return () => controller.abort()
    }, [requestId, refresh, stored, otherEdit])

    useEffect(() => {
        const controller = new AbortController()

        getItems({ signal: controller.signal })
            .then(({ items }) => {
                if (controller.signal.aborted) return

                setInventory(items.map(toBookingItem))
                setInventoryStatus('loaded')
                setInventoryNote(items.length ? '' : 'No active inventory items are available.')
            })
            .catch((error) => {
                if (controller.signal.aborted) return

                setInventoryStatus('failed')
                setInventoryNote(error.message)
            })

        return () => controller.abort()
    }, [inventoryVersion])

    const reloadInventory = useCallback(() => {
        setInventoryStatus('loading')
        setInventoryNote('Loading inventory…')
        setInventoryVersion((version) => version + 1)
    }, [])

    const saveItems = useCallback((items) => {
        latestItems.current = items
    }, [])

    const saveForm = useCallback((_form, key, attempt) => {
        if (!attempt) {
            try {
                const saved = persistedAttempt.current && readBookingEdit(userId)
                if (saved?.requestId === requestId && saved.operationId === persistedAttempt.current.operationId) {
                    clearBookingEdit(userId)
                }
            } catch {
                // The server outcome is settled even if browser storage is unavailable.
            }
            persistedAttempt.current = null
            return true
        }

        try {
            if (persistedAttempt.current) return true
            // Local rejections never send a PUT and have nothing to recover.
            if (conflict.current || sameBookingContent(attempt, currentRequest.current)) return true
            if (readBookingEdit(userId)) return false

            const body = revisionPayload(attempt, expectedUpdatedAt.current)
            const items = latestItems.current.map(({ id, name, unit, quantity }) => ({ id, name, unit, quantity }))
            writeBookingEdit(userId, { requestId, operationId: key, expectedUpdatedAt: body.expectedUpdatedAt, attempt: body, items })
            persistedAttempt.current = body
            return true
        } catch {
            return false
        }
    }, [requestId, userId])

    const putRevision = createRequestSubmitter({
        endpoint: `/api/bookings/${encodeURIComponent(requestId)}`,
        method: 'PUT',
        getAccessToken: getIdToken,
    })

    async function submitRequest(payload) {
        if (conflict.current) throw conflict.current

        // Recovery must go to the server even when the saved request already matches the attempt.
        if (payload.expectedUpdatedAt === undefined && sameBookingContent(payload, currentRequest.current)) {
            throw Object.assign(new Error('No changes to save. Change a detail or an item first.'), { code: 'BOOKING_EDIT_UNCHANGED' })
        }

        try {
            return await putRevision(persistedAttempt.current)
        } catch (error) {
            if (['BOOKING_EDIT_STALE', 'BOOKING_NOT_EDITABLE'].includes(error.code)) {
                conflict.current = error
                setSavedVersion(null)
                setLoadError(null)
                setRefresh({ conflict: error })
            }
            throw error
        }
    }

    function discardDraft() {
        try {
            const current = storedEdit(userId)
            if (current.error || (current.edit?.requestId === requestId
                && current.edit.operationId === persistedAttempt.current?.operationId)) {
                clearBookingEdit(userId)
            }
            persistedAttempt.current = null
            conflict.current = null
            setStored(storedEdit(userId))
            setSession(null)
            setSavedVersion(null)
            setLoadError(null)
            setRefresh({})
            back.current?.focus()
        } catch {
            setLoadError(new Error("Your saved changes couldn't be discarded. Allow this site to store data, then try again."))
        }
    }

    function retryLoad() {
        setLoadError(null)
        setRefresh({ ...refresh })
    }

    async function signInAgain() {
        try {
            await signOut({ reauthenticate: true })
        } catch {
            setLoadError(new Error('Unable to sign out. Please try again.'))
        }
    }

    return (
        <div className="booking-app student-booking-page">
            <PageRegion className="booking-page">
                <Link ref={back} className="student-back-home" to={path}><span aria-hidden="true">‹ </span>Back to request</Link>
                {otherEdit && (
                    <div className="booking-feedback" ref={feedback} tabIndex={-1} role="alert">
                        <p>Your changes to another request haven't been confirmed yet. Check them before editing this one.</p>
                        <Link className="student-secondary-link" to={`${requestPath(otherEdit.requestId)}/edit`}>Check the other request</Link>
                    </div>
                )}
                {stored.error && (
                    <div className="booking-feedback" ref={loadError ? null : feedback} tabIndex={-1} role="alert">
                        <p>{stored.error}</p>
                        <button className="text-button danger" type="button" onClick={discardDraft}>Discard saved changes</button>
                    </div>
                )}
                {!otherEdit && !stored.error && !loadError && !session && <p role="status">Loading request…</p>}
                {notEditable && (
                    <div className="booking-feedback is-success" ref={loadError ? null : feedback} tabIndex={-1} role="status">
                        <p>This request is {session.request.status}, so it can no longer be changed.</p>
                        <Link className="student-secondary-link" to={path}>View request</Link>
                    </div>
                )}
                {loadError && (
                    <div className="booking-feedback" ref={feedback} tabIndex={-1} role="alert">
                        <p>{loadError.message}</p>
                        {loadError.code === 'BOOKING_NOT_FOUND' && <p>Check the link and sign in with the account that submitted this request.</p>}
                        {loadError.code === 'UNAUTHENTICATED'
                            ? <button className="text-button" type="button" onClick={signInAgain}>Sign in again</button>
                            : loadError.code !== 'BOOKING_NOT_FOUND' && !stored.error && <button className="text-button" type="button" onClick={retryLoad}>Try again</button>}
                    </div>
                )}
                {savedVersion && <SavedVersion request={savedVersion} />}
            </PageRegion>
            {session && !notEditable && (
                <BookingPage
                    revision={{ reference: session.request.reference, onDone: () => navigate(path) }}
                    borrower={{ studentId: profile.id_number }}
                    savedForm={session.savedForm}
                    initialItems={session.items}
                    onDraftChange={saveItems}
                    onFormChange={saveForm}
                    onDiscardDraft={discardDraft}
                    submitRequest={submitRequest}
                    onSignIn={signInAgain}
                    onStockChanged={reloadInventory}
                    inventory={inventory}
                    inventoryStatus={inventoryStatus}
                    inventoryNote={inventoryNote}
                />
            )}
        </div>
    )
}
