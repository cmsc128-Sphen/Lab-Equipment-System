import { useEffect, useRef, useState } from 'react'

import { Link, useNavigate, useParams } from 'react-router'

import { useAuth } from '../../auth/AuthContext.js'

import { getIdToken } from '../../auth/getIdToken.js'
import { createStudentRequestClient, formatHistoryQuantity, formatStudentDate, studentRequestStatuses } from '../../services/studentRequests.js'
import { manilaToday } from '../booking/booking.js'
import './studentHome.css'

const requestClient = createStudentRequestClient({ getAccessToken: getIdToken })
const PAGE_LIMIT = 4
const EXPORT_LIMIT = 100

const statusOptions = [
    { value: 'all', label: 'All statuses' },
    ...Object.entries(studentRequestStatuses).map(([key, label]) => ({ value: key, label })),
]

function StatusBadge({ statusKey, label }) {
    return (
        <span className={`student-request-status ${statusKey}`}>
            <span className="student-status-dot" aria-hidden="true" />
            {label}
        </span>
    )
}

function ConditionBadge({ condition }) {
    return (
        <span className="student-condition-badge none">
            <span className="student-status-dot" aria-hidden="true" />
            {condition || 'No notes'}
        </span>
    )
}

function deriveDueReturned(request, today = manilaToday()) {
    const overdueDays = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${request.returnDate}T00:00:00Z`)) / 86400000)

    if (request.statusKey === 'closed') {
        return { primary: 'Returned', secondary: 'Actual return date is not recorded' }
    }

    if (request.statusKey === 'claimed') {
        if (overdueDays > 0) {
            return { primary: `${overdueDays} day${overdueDays > 1 ? 's' : ''} overdue`, secondary: `Due ${formatStudentDate(request.returnDate)}` }
        }

        return { primary: `Due ${formatStudentDate(request.returnDate)}`, secondary: '' }
    }

    if (request.statusKey === 'return_pending') {
        return { primary: 'Return submitted', secondary: `Due ${formatStudentDate(request.returnDate)}` }
    }

    if (request.statusKey === 'pending' || request.statusKey === 'approved' || request.statusKey === 'ready') {
        return { primary: 'Awaiting pickup', secondary: `Pickup ${formatStudentDate(request.borrowDate)}` }
    }

    if (request.statusKey === 'denied' || request.statusKey === 'cancelled') {
        return { primary: request.status, secondary: formatStudentDate(request.createdAt.slice(0, 10)) }
    }

    return { primary: `Due ${formatStudentDate(request.returnDate)}`, secondary: '' }
}

function deriveDisplayStatus(request, today = manilaToday()) {
    if (request.statusKey === 'claimed' && request.returnDate < today) {
        return { key: 'overdue', label: 'Overdue' }
    }

    if (request.statusKey === 'closed') {
        return { key: 'closed', label: 'Returned' }
    }

    return { key: request.statusKey, label: request.status }
}

function csvCell(value) {
    return `"${String(value ?? '').replaceAll('"', '""')}"`
}

function RequestList() {
    const [result, setResult] = useState(null)
    const [page, setPage] = useState(1)
    const [statusFilter, setStatusFilter] = useState('all')
    const [dateRange, setDateRange] = useState('semester')
    const [search, setSearch] = useState('')
    const [debouncedSearch, setDebouncedSearch] = useState('')
    const [exporting, setExporting] = useState(false)
    const [exportError, setExportError] = useState('')
    const queryKey = JSON.stringify([page, statusFilter, dateRange, debouncedSearch])
    const currentResult = result?.key === queryKey ? result : null
    const records = currentResult?.records ?? []
    const total = currentResult?.total ?? 0
    const error = currentResult?.error ?? ''
    const loading = currentResult === null
    const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT))
    const pageItems = totalPages <= 4
        ? Array.from({ length: totalPages }, (_value, index) => index + 1)
        : page <= 2
            ? [1, 2, 'ellipsis', totalPages]
            : page >= totalPages - 1
                ? [1, 'ellipsis', totalPages - 1, totalPages]
                : [1, 'leading-ellipsis', page - 1, page, page + 1, 'trailing-ellipsis', totalPages]

    useEffect(() => {
        const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250)
        return () => clearTimeout(timer)
    }, [search])

    useEffect(() => {
        const controller = new AbortController()

        requestClient.loadHistory({
            page,
            limit: PAGE_LIMIT,
            status: statusFilter,
            dateRange,
            search: debouncedSearch,
            signal: controller.signal,
        })
            .then((loadResult) => {
                if (controller.signal.aborted) return
                setResult({ ...loadResult, key: queryKey, error: '' })
            })
            .catch((loadError) => {
                if (!controller.signal.aborted) {
                    setResult({ key: queryKey, records: [], total: 0, error: loadError.message })
                }
            })

        return () => controller.abort()
    }, [page, statusFilter, dateRange, debouncedSearch, queryKey])

    async function exportRecords() {
        setExporting(true)
        setExportError('')

        try {
            const firstPage = await requestClient.loadHistory({
                page: 1, limit: EXPORT_LIMIT, status: statusFilter, dateRange, search: debouncedSearch,
            })
            const allRecords = [...firstPage.records]
            const pages = Math.ceil(firstPage.total / EXPORT_LIMIT)

            for (let currentPage = 2; currentPage <= pages; currentPage += 1) {
                const nextPage = await requestClient.loadHistory({
                    page: currentPage, limit: EXPORT_LIMIT, status: statusFilter, dateRange, search: debouncedSearch,
                })
                allRecords.push(...nextPage.records)
            }

            const rows = [
                ['Item', 'Reference', 'Subject', 'Quantity', 'Pickup date', 'Due date', 'Status', 'Condition'].map(csvCell).join(','),
                ...allRecords.map((record) => [
                    record.name,
                    record.request.reference,
                    record.request.subject,
                    formatHistoryQuantity(record),
                    record.request.borrowDate,
                    record.request.returnDate,
                    deriveDisplayStatus(record.request).label,
                    'Not recorded',
                ].map(csvCell).join(',')),
            ]
            const blob = new Blob([`\uFEFF${rows.join('\r\n')}`], { type: 'text/csv;charset=utf-8' })
            const url = URL.createObjectURL(blob)
            const link = document.createElement('a')
            link.href = url
            link.download = 'my-requests.csv'
            document.body.append(link)
            link.click()
            link.remove()
            setTimeout(() => URL.revokeObjectURL(url), 0)
        } catch (exportLoadError) {
            setExportError(exportLoadError.message)
        } finally {
            setExporting(false)
        }
    }

    return (
        <>
            <div className="student-dashboard-heading">
                <h1>My requests</h1>
                <p>Your booking requests, borrowing activity and return status.</p>
            </div>
            <div className="student-requests-filters">
                <div className="student-filter-group">
                    <label htmlFor="student-search">Find a record</label>
                    <input
                        id="student-search"
                        className="student-filter-input"
                        type="text"
                        placeholder="Search item name or reference"
                        value={search}
                        onChange={(event) => {
                            setSearch(event.target.value)
                            setPage(1)
                        }}
                    />
                </div>
                <div className="student-filter-group">
                    <label htmlFor="student-status-filter">Status</label>
                    <select
                        id="student-status-filter"
                        className="student-filter-select"
                        value={statusFilter}
                        onChange={(event) => {
                            setStatusFilter(event.target.value)
                            setPage(1)
                        }}
                    >
                        {statusOptions.map((opt) => (
                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                    </select>
                </div>
                <div className="student-filter-group">
                    <label htmlFor="student-date-range">Date range</label>
                    <select
                        id="student-date-range"
                        className="student-filter-select"
                        value={dateRange}
                        onChange={(event) => {
                            setDateRange(event.target.value)
                            setPage(1)
                        }}
                    >
                        <option value="semester">This semester</option>
                        <option value="all">All time</option>
                    </select>
                </div>
                <button
                    className="student-export-button"
                    type="button"
                    disabled={exporting || search.trim() !== debouncedSearch}
                    onClick={exportRecords}
                >
                    {exporting ? 'Exporting…' : 'Export my records'}
                </button>
            </div>
            {exportError && <p className="student-dashboard-error" role="alert">{exportError}</p>}
            <section className="student-dashboard-panel student-requests-list" aria-labelledby="my-requests-title">
                <div className="student-section-heading">
                    <h2 id="my-requests-title">Request and borrowing history</h2>
                </div>
                {error && <p className="student-dashboard-error" role="alert">{error}</p>}
                <div className="student-request-table-wrap">
                    <table className="student-request-table">
                        <thead>
                            <tr>
                                <th scope="col">Item / request</th>
                                <th scope="col">Quantity</th>
                                <th scope="col">Borrowed / pickup</th>
                                <th scope="col">Due / returned</th>
                                <th scope="col">Status</th>
                                <th scope="col">Condition</th>
                                <th scope="col">Action</th>
                            </tr>
                        </thead>
                        <tbody>
                            {records.map((record) => {
                                const request = record.request
                                const dueInfo = deriveDueReturned(request)
                                const displayStatus = deriveDisplayStatus(request)
                                const isCollected = ['claimed', 'return_pending', 'closed'].includes(request.statusKey)
                                return (
                                    <tr key={record.id}>
                                        <td>
                                            <Link className="student-item-link" to={`/student/requests/${encodeURIComponent(request.id)}`}>
                                                {record.name}
                                            </Link>
                                            <span>{request.reference} · {request.subject}</span>
                                        </td>
                                        <td>{formatHistoryQuantity(record)}</td>
                                        <td>{isCollected ? formatStudentDate(request.borrowDate) : 'Not collected'}</td>
                                        <td>
                                            <span className="student-due-primary">{dueInfo.primary}</span>
                                            {dueInfo.secondary && <span className="student-due-secondary">{dueInfo.secondary}</span>}
                                        </td>
                                        <td><StatusBadge statusKey={displayStatus.key} label={displayStatus.label} /></td>
                                        <td><ConditionBadge /></td>
                                        <td>
                                            <Link className="student-view-request" to={`/student/requests/${encodeURIComponent(request.id)}`}>
                                                View details
                                            </Link>
                                        </td>
                                    </tr>
                                )
                            })}
                            {loading && records.length === 0 && <tr><td colSpan="7"><span role="status">Loading your borrowing history…</span></td></tr>}
                            {!loading && !error && records.length === 0 && <tr><td className="student-empty-cell" colSpan="7">No matching records found.</td></tr>}
                            {error && records.length === 0 && !loading && <tr><td className="student-empty-cell" colSpan="7">Your borrowing history could not be loaded.</td></tr>}
                        </tbody>
                    </table>
                </div>
                <div className="student-request-pagination">
                    <span>Showing {total ? (page - 1) * PAGE_LIMIT + 1 : 0}–{Math.min(page * PAGE_LIMIT, total)} of {total} records</span>
                    <div className="student-pagination-buttons">
                        <button type="button" aria-label="Previous page" disabled={loading || page <= 1} onClick={() => setPage((c) => Math.max(1, c - 1))}>‹</button>
                        {pageItems.map((item, index) => (
                            typeof item === 'number'
                                ? (
                                    <button
                                        key={item}
                                        type="button"
                                        className={item === page ? 'student-page-active' : ''}
                                        aria-current={item === page ? 'page' : undefined}
                                        disabled={loading}
                                        onClick={() => setPage(item)}
                                    >
                                        {item}
                                    </button>
                                )
                                : <span className="student-pagination-ellipsis" key={`${item}-${index}`} aria-hidden="true">…</span>
                        ))}
                        <button type="button" aria-label="Next page" disabled={loading || page >= totalPages} onClick={() => setPage((c) => Math.min(totalPages, c + 1))}>›</button>
                    </div>
                </div>
            </section>
            <p className="student-requests-footer">Dates shown are the saved pickup and due dates. Actual checkout/return timestamps and item condition are not recorded yet.</p>
        </>
    )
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

        requestClient.loadDetail(requestId, { signal: controller.signal })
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

    if (loading) return <main className="student-dashboard"><p role="status">Loading request details…</p></main>

    return (
        <main className="student-dashboard">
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
                    <section className="student-dashboard-panel student-request-detail">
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
                    </section>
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
        : <main className="student-dashboard"><RequestList key={profile.id} /></main>
}
