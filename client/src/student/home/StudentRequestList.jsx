import { useEffect, useState } from 'react'

import { Link } from 'react-router'

import { useAuth } from '../../auth/AuthContext.js'

import { getIdToken } from '../../auth/getIdToken.js'

import { createStudentRequestClient, formatStudentDate, studentRequestStatuses } from '../../services/studentRequests.js'

import { activityDate, activityStatus, checkoutDate, itemActivity, quantityLabel, returnSummary } from './requestActivity.js'

const requestClient = createStudentRequestClient({ getAccessToken: getIdToken })

const pageLimit = 4

export function RequestStatus({ request }) {
    const status = activityStatus(request)

    return <span className={`student-request-status ${status.key}`}>{status.label}</span>
}

export default function StudentRequestList() {
    const { signOut } = useAuth()

    const [page, setPage] = useState(1)

    const [status, setStatus] = useState('all')

    const [dateRange, setDateRange] = useState('semester')

    const [search, setSearch] = useState('')

    const [searchText, setSearchText] = useState('')

    const [refresh, setRefresh] = useState(0)

    const [result, setResult] = useState(null)

    const key = JSON.stringify([page, status, dateRange, searchText, refresh])

    const current = result?.key === key ? result : null

    const loading = current === null

    const requests = current?.requests ?? []

    const total = current?.total ?? 0

    const pages = Math.max(1, Math.ceil(total / pageLimit))

    const pageNumbers = [...new Set([1, page - 1, page, page + 1, pages])].filter((value) => value >= 1 && value <= pages).sort((left, right) => left - right)

    useEffect(() => {
        const timer = setTimeout(() => { setSearchText(search.trim()); setPage(1) }, 250)

        return () => clearTimeout(timer)
    }, [search])

    useEffect(() => {
        const controller = new AbortController()

        requestClient.loadActivityPage({ page, limit: pageLimit, status, dateRange, search: searchText, signal: controller.signal })
            .then((data) => {
                if (controller.signal.aborted) return

                // A cancellation/filter change can remove the final row of the last page.
                const lastPage = Math.max(1, Math.ceil(data.total / pageLimit))

                if (page > lastPage) { setPage(lastPage); return }

                setResult({ ...data, key })
            })
            .catch((error) => {
                if (!controller.signal.aborted) setResult({ key, requests: [], total: 0, error: error.message, code: error.code })
            })

        return () => controller.abort()
    }, [page, status, dateRange, searchText, refresh, key])

    async function signInAgain() {
        try {
            await signOut({ reauthenticate: true })
        } catch {
            setResult((saved) => ({ ...saved, error: 'Unable to sign out. Try again.' }))
        }
    }

    return <>
        <div className="student-dashboard-heading">
            <h1>My requests</h1>
            <p>Your booking requests, borrowing activity and return status.</p>
        </div>
        <div className="student-requests-filters">
            <div className="student-filter-group">
                <label htmlFor="request-search">Find a record</label>
                <input id="request-search" className="student-filter-input" placeholder="Search item name or reference" maxLength={100}
                    value={search} onChange={(event) => setSearch(event.target.value)} />
            </div>
            <div className="student-filter-group">
                <label htmlFor="request-status">Status</label>
                <select id="request-status" className="student-filter-select" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1) }}>
                    <option value="all">All statuses</option>
                    {Object.entries(studentRequestStatuses).map(([value, label]) => <option key={value} value={value}>
                        {value === 'closed' ? 'Completed / returned' : value === 'return_pending' ? 'Awaiting inspection' : label}
                    </option>)}
                </select>
            </div>
            <div className="student-filter-group">
                <label htmlFor="request-date">Date range</label>
                <select id="request-date" className="student-filter-select" value={dateRange} onChange={(event) => { setDateRange(event.target.value); setPage(1) }}>
                    <option value="semester">This semester</option><option value="all">All time</option>
                </select>
            </div>
        </div>
        <section className="student-dashboard-panel student-activity-list" aria-label="Request and borrowing history" aria-busy={loading}>
            <h2>Request and borrowing history</h2>
            {current?.error ? <div className="student-activity-feedback">
                <p className="student-dashboard-error" role="alert">{current.error}</p>
                <button className="student-secondary-link" type="button" onClick={current.code === 'UNAUTHENTICATED' ? signInAgain : () => setRefresh((value) => value + 1)}>
                    {current.code === 'UNAUTHENTICATED' ? 'Sign in again' : 'Try again'}
                </button>
            </div> : <div className="student-request-table-wrap">
                <table className="student-request-table student-activity-table">
                    <thead><tr><th>Request</th><th>Items and quantities</th><th>Checkout / pickup</th><th>Due / returned</th><th>Booking status</th><th>Return summary</th><th>Action</th></tr></thead>
                    <tbody>
                        {loading && <tr><td colSpan={7} role="status">Loading your requests…</td></tr>}
                        {!loading && requests.length === 0 && <tr><td colSpan={7}>No requests match these filters.</td></tr>}
                        {requests.map((request) => <tr key={request.id}>
                            <td><strong>{request.reference}</strong><span>{request.subject}</span></td>
                            <td><ul className="student-activity-items">{request.items.map((item) => {
                                const { fulfillment } = itemActivity(request, item)

                                const quantity = fulfillment ? fulfillment.qty_issued
                                    : ['approved', 'ready'].includes(request.statusKey) ? item.approved * 100 : item.quantity

                                return <li key={item.id}>{quantityLabel(quantity, item.unit)} {item.name}</li>
                            })}</ul></td>
                            <td>{checkoutDate(request) ? activityDate(checkoutDate(request)) : ['claimed', 'return_pending', 'closed'].includes(request.statusKey) ? 'Not recorded' : 'Not collected'}</td>
                            <td>{request.activity?.latestReturnAt && <><strong>{activityStatus(request).label === 'Returned' ? 'Returned' : 'Partial return'}</strong><span>{activityDate(request.activity.latestReturnAt)}</span></>}
                                {['pending', 'approved', 'ready'].includes(request.statusKey)
                                    ? <><strong>Awaiting pickup</strong><span>Pickup {formatStudentDate(request.borrowDate)}</span></>
                                    : ['cancelled', 'denied'].includes(request.statusKey)
                                        ? <span>{request.status}</span>
                                        : <span>Due {formatStudentDate(request.returnDate)}</span>}
                            </td>
                            <td><RequestStatus request={request} /></td>
                            <td>{returnSummary(request).map((text, index) => <span key={index}>{text}</span>)}</td>
                            <td><Link className="student-view-request" aria-label={`View details for ${request.reference}`} to={`/student/requests/${request.id}`}>View details</Link></td>
                        </tr>)}
                    </tbody>
                </table>
            </div>}
            <div className="student-request-pagination">
                <span>{loading ? 'Loading requests' : `Showing ${requests.length ? (page - 1) * pageLimit + 1 : 0}–${Math.min(page * pageLimit, total)} of ${total} requests`}</span>
                <div className="student-pagination-buttons">
                    <button type="button" aria-label="Previous page" disabled={loading || page <= 1} onClick={() => setPage((value) => value - 1)}>‹</button>
                    {pageNumbers.map((number, index) => <span key={number}>
                        {index > 0 && number - pageNumbers[index - 1] > 1 && <span className="student-pagination-ellipsis">…</span>}
                        <button type="button" aria-label={`Page ${number}`} aria-current={number === page ? 'page' : undefined}
                            className={number === page ? 'student-page-active' : ''} disabled={loading} onClick={() => setPage(number)}>{number}</button>
                    </span>)}
                    <button type="button" aria-label="Next page" disabled={loading || page >= pages} onClick={() => setPage((value) => value + 1)}>›</button>
                </div>
            </div>
        </section>
    </>
}
