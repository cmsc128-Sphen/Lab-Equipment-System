import { useEffect, useState } from 'react'

import { Link, useParams, useSearchParams } from 'react-router'

import { useAuth } from '../auth/AuthContext.js'

import { getIdToken } from '../auth/getIdToken.js'

import { createStaffHistoryClient } from '../services/staffHistory.js'

import MissingEquipment from '../components/MissingEquipment.jsx'

import ConditionHistory from './ConditionHistory.jsx'

import { studentRequestStatuses, formatStudentDate } from '../services/studentRequests.js'

import { activityDate, checkoutDate, itemActivity, quantityLabel, returnSummary } from '../student/home/requestActivity.js'

import { StaffStatus, RecordFields, RecordItems, StaffReadError, HistoryPagination } from './StaffRecordParts.jsx'

import './staffHistory.css'

const client = createStaffHistoryClient({ getAccessToken: getIdToken })

function RecordList({ onSignIn }) {
    const [filters, setFilters] = useState({ status: 'all', dateRange: 'semester', search: '', condition: 'all' })

    const [searchText, setSearchText] = useState('')

    const [page, setPage] = useState(1)

    const [refresh, setRefresh] = useState(0)

    const [result, setResult] = useState(null)

    const key = JSON.stringify([filters, page, refresh])

    const current = result?.key === key ? result : null

    useEffect(() => {
        const timer = setTimeout(() => { setFilters((saved) => ({ ...saved, search: searchText.trim() })); setPage(1) }, 250)

        return () => clearTimeout(timer)
    }, [searchText])

    useEffect(() => {
        const controller = new AbortController()

        client.listRecords({ ...filters, page, limit: 4 }, controller.signal).then((data) => {
            if (controller.signal.aborted) return

            if (page > Math.max(1, Math.ceil(data.total / 4))) { setPage(Math.max(1, Math.ceil(data.total / 4))); return }

            setResult({ key, ...data })
        }).catch((error) => { if (!controller.signal.aborted) setResult({ key, error }) })

        return () => controller.abort()
    }, [filters, page, refresh, key])

    function changeFilter(field, value) {
        setFilters((saved) => ({ ...saved, [field]: value }))

        setPage(1)
    }

    return <main className="staff-history-page staff-records-page">
        <header className="staff-history-heading"><h1>Staff records</h1><p>Student booking requests, borrowing activity and return history.</p></header>
        <div className="staff-history-filters">
            <label>Find a record<input placeholder="Search student, item name or reference" maxLength={100} value={searchText} onChange={(event) => setSearchText(event.target.value)} /></label>
            <label>Status<select value={filters.status} onChange={(event) => changeFilter('status', event.target.value)}><option value="all">All statuses</option>
                {Object.entries(studentRequestStatuses).map(([key, label]) => <option key={key} value={key}>{key === 'closed' ? 'Completed / returned' : key === 'return_pending' ? 'Awaiting inspection' : label}</option>)}</select></label>
            <label>Date range<select value={filters.dateRange} onChange={(event) => changeFilter('dateRange', event.target.value)}><option value="semester">This semester</option><option value="all">All time</option></select></label>
            <label>Condition<select value={filters.condition} onChange={(event) => changeFilter('condition', event.target.value)}>
                <option value="all">All conditions</option><option value="good">Good returned</option><option value="damaged">Damaged returned</option><option value="outstanding">Outstanding equipment</option><option value="missing">Under missing investigation</option><option value="loss">Loss resolved</option>
            </select></label>
        </div>
        <section className="staff-history-panel" aria-label="Request and borrowing history" aria-busy={!current}>
            <h2>Request and borrowing history</h2>
            {current?.error ? <StaffReadError error={current.error} onRetry={() => setRefresh((value) => value + 1)} onSignIn={onSignIn} />
                : <div className="staff-history-scroll"><table className="staff-history-table staff-records-list">
                    <thead><tr><th>Student</th><th>Request</th><th>Items and quantities</th><th>Checked out</th><th>Due / returned</th><th>Booking status</th><th>Return summary</th><th>Action</th></tr></thead>
                    <tbody>
                        {!current && <tr><td colSpan={8} role="status">Loading staff records…</td></tr>}
                        {current?.items?.length === 0 && <tr><td colSpan={8}>No records match these filters.</td></tr>}
                        {current?.items?.map((record) => <tr key={record.id}>
                            <td><strong>{record.borrower.name}</strong><span>{record.borrower.id_number}</span></td>
                            <td><Link to={`/staff/records/${record.id}`}>{record.reference}</Link></td>
                            <td><ul>{record.items.map((item) => {
                                const { fulfillment } = itemActivity(record, item)

                                return <li key={item.id}>{quantityLabel(fulfillment ? fulfillment.qty_issued : ['approved', 'ready'].includes(record.statusKey) ? item.approved * 100 : item.quantity, item.unit)} {item.name}</li>
                            })}</ul></td>
                            <td>{checkoutDate(record) ? activityDate(checkoutDate(record)) : 'Not collected'}</td>
                            <td>{record.activity?.latestReturnAt && <span>Verified return {activityDate(record.activity.latestReturnAt)}</span>}Due {formatStudentDate(record.returnDate)}</td>
                            <td><StaffStatus record={record} /></td>
                            <td>{returnSummary(record).map((text, index) => <span key={index}>{text}</span>)}</td>
                            <td><Link className="staff-history-button" to={`/staff/records/${record.id}`}>View details</Link></td>
                        </tr>)}
                    </tbody>
                </table></div>}
            <HistoryPagination page={page} total={current?.total ?? 0} limit={4} loading={!current} onPage={setPage} />
        </section>
    </main>
}

function RecordDetail({ id, onSignIn }) {
    const [params] = useSearchParams()

    const snapshot = params.get('snapshot') ?? ''

    const [refresh, setRefresh] = useState(0)

    const [result, setResult] = useState(null)

    const key = `${id}:${snapshot}:${refresh}`

    const current = result?.key === key ? result : null

    const record = current?.record

    useEffect(() => {
        const controller = new AbortController()

        client.record(id, { snapshot, signal: controller.signal }).then((record) => {
            if (!controller.signal.aborted) setResult({ key, record })
        }).catch((error) => { if (!controller.signal.aborted) setResult({ key, error }) })

        return () => controller.abort()
    }, [id, snapshot, refresh, key])

    function actorName(actorId) {
        const actor = record.actors.find((entry) => entry.id === actorId)

        return actor ? `${actor.first_name} ${actor.last_name}`.trim() : 'lab staff'
    }

    const cutoff = record?.snapshot ? Date.parse(record.snapshot.at) : Infinity

    const history = record ? [
        { id: 'submission', at: record.createdAt, label: `Submitted by ${record.borrower.name}` },
        ...record.events.filter((event) => event.event_type !== 'booking.submitted').map((event) => ({ id: event.id, at: event.payload.occurredAt ?? event.created_at,
            label: `${{ 'booking.approved': 'Approved', 'booking.denied': 'Disapproved', 'booking.ready': 'Ready for pickup' }[event.event_type]} by ${actorName(event.payload.actorId)}` })),
        ...(checkoutDate(record) ? [{ id: 'checkout', at: checkoutDate(record), label: `Checked out by ${actorName(record.activity.fulfillments.find((line) => line.qty_issued > 0)?.issued_by)}` }] : []),
        ...(record.activity?.inspections ?? []).map((inspection) => ({ id: inspection.id, at: inspection.created_at,
            label: `Return ${inspection.return_request.return_no} inspected by ${actorName(inspection.inspected_by)}`, notes: inspection.notes })),
        ...(record.cancellation ? [{ id: 'cancelled', at: record.cancellation.at, label: `Booking ${record.cancellation.kind}`, notes: record.cancellation.reason }] : []),
    ].filter((entry) => Date.parse(entry.at) <= cutoff).sort((left, right) => Date.parse(left.at) - Date.parse(right.at)) : []

    return <main className="staff-history-page staff-records-page">
        <Link className="staff-history-button" to="/staff/records">Back to records</Link>
        <header className="staff-history-heading"><h1>{record?.snapshot ? 'Historical booking snapshot' : 'Booking and return record'}</h1></header>
        {!current && <p role="status">Loading booking record…</p>}
        {current?.error && <StaffReadError error={current.error} onRetry={() => setRefresh((value) => value + 1)} onSignIn={onSignIn} />}
        {record && <section className="staff-history-panel staff-record-detail">
            <div className="staff-history-title"><h2>Request {record.reference}</h2><StaffStatus record={record} /></div>
            <RecordFields record={record} />
            <RecordItems record={record} />
            {record.activity && <MissingEquipment key={`${record.id}:${record.updatedAt}:${record.snapshot?.at ?? ''}`} record={record} />}
            {record.activity && <ConditionHistory key={`${record.id}:${record.snapshot?.at ?? 'current'}`} record={record} onChanged={() => setRefresh((value) => value + 1)} />}
            <section className="staff-record-history" aria-label="Request and inspection history"><h3>Request and inspection history</h3>
                <ol>{history.map((entry) => <li key={entry.id}><time>{activityDate(entry.at)}</time> — {entry.label}{entry.notes && <p>{entry.notes}</p>}</li>)}</ol>
                {record.activity?.historyTruncated && <p>Showing the latest 50 inspections. Current totals include earlier inspections.</p>}
            </section>
            {record.activity && <nav className="staff-snapshot-links" aria-label="Record snapshots">
                {checkoutDate(record) && <Link className="staff-history-button" to={`?snapshot=checkout`}>View checkout snapshot</Link>}
                {record.snapshots.map((entry) => <Link className="staff-history-button" key={entry.id} to={`?snapshot=${entry.id}`}>Return snapshot · {activityDate(entry.at)}</Link>)}
                <Link className="staff-history-button" to={`/staff/records/${record.id}`}>View current record</Link>
            </nav>}
            {record.snapshot ? <p className="staff-history-notice">Historical snapshot at {activityDate(record.snapshot.at)}. View current record for the latest saved outcome.</p>
                : ['claimed', 'return_pending'].includes(record.statusKey) && <Link className="staff-history-button" to={`/staff/returns?request=${record.id}`}>Process return / chemical usage</Link>}
        </section>}
    </main>
}

export default function StaffRecordsPage() {
    const { requestId } = useParams()

    const { profile, session, signOut } = useAuth()

    const [signOutError, setSignOutError] = useState('')

    async function signIn() {
        try {
            await signOut()
        } catch {
            setSignOutError('Unable to sign out. Try again; your current record remains available.')
        }
    }

    const key = `${profile.id}:${session?.access_token}`

    return <>{signOutError && <p role="alert">{signOutError}</p>}{requestId ? <RecordDetail key={key} id={requestId} onSignIn={signIn} /> : <RecordList key={key} onSignIn={signIn} />}</>
}
