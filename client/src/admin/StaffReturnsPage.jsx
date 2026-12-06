import { useEffect, useRef, useState } from 'react'

import { Link, useSearchParams } from 'react-router'

import { useAuth } from '../auth/AuthContext.js'

import { getIdToken } from '../auth/getIdToken.js'

import { createStaffHistoryClient } from '../services/staffHistory.js'

import { handoverIntent, chemicalIntent, readReturnOperations, saveReturnOperation, clearReturnOperation, sendReturnOperation } from '../services/returnOperations.js'

import { quantityLabel } from '../student/home/requestActivity.js'

import { RecordFields, RecordItems, StaffStatus, StaffReadError, HistoryPagination } from './StaffRecordParts.jsx'

import './staffHistory.css'

import MissingEquipment from '../components/MissingEquipment.jsx'

const client = createStaffHistoryClient({ getAccessToken: getIdToken })

function savedOperations(accountId) {
    try {
        return { items: readReturnOperations(accountId), error: '' }
    } catch {
        return { items: [], error: 'Browser storage is unavailable. Allow storage and retry saved-operation checks before saving.' }
    }
}

function InspectionForm({ record, blocked, onSave }) {
    const lines = record.items.filter((item) => record.activity?.fulfillments.some((line) => line.request_item_id === item.id && line.is_returnable && line.qty_outstanding > 0))

    const [values, setValues] = useState(() => Object.fromEntries(
        lines.map((item) => [item.id, { good: '0', damaged: '0', notes: '' }]),
    ))

    const [notes, setNotes] = useState('')

    const [review, setReview] = useState(null)

    const [error, setError] = useState('')

    const heading = useRef(null)

    useEffect(() => { if (review) heading.current?.focus() }, [review])

    function update(id, field, value) {
        setValues((saved) => ({ ...saved, [id]: { ...saved[id], [field]: value } }))
    }

    function prepare(event) {
        event.preventDefault()

        try {
            setReview(handoverIntent(record, values, notes))

            setError('')
        } catch (error) {
            setError(error.message)
        }
    }

    if (!lines.length) return <section aria-label="Saved return summary"><h3>Equipment return summary</h3><RecordItems record={record} /></section>

    if (review) return <section className="staff-inspection-section" aria-label="Review inspection">
        <h3 ref={heading} tabIndex={-1}>Review inspection</h3>
        <div className="staff-history-scroll"><table className="staff-history-table"><thead><tr><th>Equipment</th><th>Good received</th><th>Damaged received</th><th>Still outstanding</th><th>Line notes</th></tr></thead>
            <tbody>{review.payload.items.map((line) => {
                const source = record.items.find((item) => item.id === line.requestItemId)

                return <tr key={line.requestItemId}><td>{source.name}</td>
                    <td>{quantityLabel(line.good, source.unit)}</td><td>{quantityLabel(line.damaged, source.unit)}</td><td>{quantityLabel(record.activity.fulfillments.find((item) => item.request_item_id === source.id).qty_outstanding - line.good - line.damaged, source.unit)}</td><td>{line.notes || '—'}</td></tr>
            })}</tbody></table></div>
        <p>{review.payload.notes}</p>
        <p>Good equipment becomes available. Damaged equipment is unavailable; not-received quantities stay outstanding.</p>
        <div className="staff-form-actions"><button className="staff-history-button" type="button" disabled={blocked} onClick={() => setReview(null)}>Back to inspection</button>
            <button className="staff-history-button primary" type="button" disabled={blocked} onClick={() => onSave(review)}>Save inspection</button></div>
    </section>

    return <form className="staff-inspection-section" onSubmit={prepare} aria-label="Equipment inspection">
        <h3>Equipment inspection</h3>
        <p>Record the equipment physically handed over. The remainder stays outstanding.</p>
        {error && <p className="staff-history-error" role="alert">{error}</p>}
        <fieldset disabled={blocked}>
            <div className="staff-history-scroll"><table className="staff-history-table staff-inspection-table">
                <thead><tr><th>Equipment</th><th>Issued</th><th>Received earlier</th><th>Good</th><th>Damaged</th><th>Not received</th></tr></thead>
                <tbody>{lines.map((item) => {
                    const fulfillment = record.activity.fulfillments.find((entry) => entry.request_item_id === item.id)

                    return <tr key={item.id}><td><strong>{item.name}</strong><label className="staff-line-notes">Line notes
                        <input aria-label={`Line notes for ${item.name}`} maxLength={2000} value={values[item.id]?.notes ?? ''} onChange={(event) => update(item.id, 'notes', event.target.value)} /></label></td>
                        <td>{quantityLabel(fulfillment.qty_issued, item.unit)}</td>
                        <td>{quantityLabel(fulfillment.qty_returned_good + fulfillment.qty_returned_damaged, item.unit)}</td>
                        {['good', 'damaged'].map((field) => <td key={field}><input type="number" min="0" step={item.unit === 'pcs' ? '1' : '0.01'}
                            aria-label={`${{ good: 'Good', damaged: 'Damaged', notReceived: 'Not received' }[field]} quantity for ${item.name}`}
                            value={values[item.id]?.[field] ?? '0'} onFocus={(event) => event.target.select()}
                            onBlur={(event) => { if (event.target.value === '') update(item.id, field, '0') }}
                            onChange={(event) => update(item.id, field, event.target.value)} /></td>)}
                        <td>{quantityLabel(Math.max(0, fulfillment.qty_outstanding - Number(values[item.id]?.good || 0) * 100 - Number(values[item.id]?.damaged || 0) * 100), item.unit)}</td>
                    </tr>
                })}</tbody>
            </table></div>
            <label className="staff-remarks">Inspection remarks<textarea maxLength={2000} rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
            <div className="staff-form-actions"><button type="submit" className="staff-history-button primary">Review return</button></div>
        </fieldset>
    </form>
}

function ChemicalForm({ record, blocked, onSave }) {
    const [values, setValues] = useState(() => Object.fromEntries(
        record.items.filter((item) => item.type === 'chemical').map((item) => [item.id, { used: '0', discarded: '0' }]),
    ))

    const [notes, setNotes] = useState('')

    const [review, setReview] = useState(null)

    const [error, setError] = useState('')

    const chemicals = record.items.filter((item) => item.type === 'chemical'
        && record.activity?.fulfillments.some((line) => line.request_item_id === item.id && line.qty_issued > 0))

    if (!chemicals.length) return null

    const pending = chemicals.some((item) => !record.activity.chemicalUsages.find((usage) => usage.request_item_id === item.id)?.revision)

    function prepare(event) {
        event.preventDefault()

        try {
            setReview(chemicalIntent(record, values, notes))

            setError('')
        } catch (error) {
            setError(error.message)
        }
    }

    return <form className="staff-inspection-section" onSubmit={prepare} aria-label="Chemical usage and disposal">
        <h3>Chemical usage and disposal</h3>
        <p>Unused chemicals are discarded and do not return to available stock. Chemical usage is saved separately from equipment inspection.</p>
        {error && <p className="staff-history-error" role="alert">{error}</p>}
        <fieldset disabled={blocked || !pending || Boolean(review)}><div className="staff-history-scroll"><table className="staff-history-table">
            <thead><tr><th>Chemical</th><th>Issued</th><th>Used</th><th>Discarded</th></tr></thead>
            <tbody>{chemicals.map((item) => {
                const line = record.activity.fulfillments.find((line) => line.request_item_id === item.id)

                const usage = record.activity.chemicalUsages.find((usage) => usage.request_item_id === item.id)?.revision

                return <tr key={item.id}><td>{item.name}</td><td>{quantityLabel(line.qty_issued, item.unit)}</td>
                    {['used', 'discarded'].map((field) => <td key={field}>{usage ? quantityLabel(usage[field], item.unit) : <input type="number" min="0" step="0.01"
                        aria-label={`${field === 'used' ? 'Used' : 'Discarded'} amount of ${item.name}`} value={values[item.id]?.[field] ?? '0'}
                        onFocus={(event) => event.target.select()}
                        onBlur={(event) => {
                            if (event.target.value === '') setValues((saved) => ({ ...saved, [item.id]: { ...saved[item.id], [field]: '0' } }))
                        }}
                        onChange={(event) => setValues((saved) => ({ ...saved, [item.id]: { ...saved[item.id], [field]: event.target.value } }))} />}</td>)}
                </tr>
            })}</tbody>
        </table></div>
            {pending && <label className="staff-remarks">Chemical usage notes<textarea rows={2} maxLength={2000} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>}
        </fieldset>
        {review ? <section className="staff-history-notice" aria-label="Review chemical usage"><h4>Review chemical usage</h4>
            {review.payload.items.map((line) => {
                const item = record.items.find((item) => item.id === line.requestItemId)

                return <p key={line.requestItemId}>{item.name}: {quantityLabel(line.used, item.unit)} used; {quantityLabel(line.discarded, item.unit)} discarded</p>
            })}
            <div className="staff-form-actions"><button className="staff-history-button" type="button" disabled={blocked} onClick={() => setReview(null)}>Back to chemical usage</button>
                <button className="staff-history-button primary" type="button" disabled={blocked} onClick={() => onSave(review)}>Save chemical usage</button></div>
        </section> : pending ? <div className="staff-form-actions"><button className="staff-history-button" type="submit" disabled={blocked}>Review chemical usage</button></div>
            : <p>Chemical usage is recorded. Corrections require the separate authorized correction workflow.</p>}
    </form>
}

function ReturnWorkspace({ accountId, role, onSignIn }) {
    const [params, setParams] = useSearchParams()

    const [search, setSearch] = useState('')

    const [searchText, setSearchText] = useState('')

    const [page, setPage] = useState(1)

    const [refresh, setRefresh] = useState(0)

    const [list, setList] = useState(null)

    const [detail, setDetail] = useState(null)

    const [recovery, setRecovery] = useState(() => savedOperations(accountId))

    const [notice, setNotice] = useState(null)

    const [saving, setSaving] = useState(false)

    const [stale, setStale] = useState(false)

    const inFlight = useRef(false)

    const saveController = useRef(null)

    const listKey = JSON.stringify([searchText, page, refresh])

    const currentList = list?.key === listKey ? list : null

    const selectedId = params.get('request') || currentList?.items?.[0]?.id

    const detailKey = `${selectedId}:${refresh}`

    const currentDetail = detail?.key === detailKey ? detail : null

    const record = currentDetail?.record

    const blocked = saving || stale || Boolean(recovery.error) || recovery.items.length > 0 || !currentDetail || Boolean(currentDetail.error)

    useEffect(() => {
        const timer = setTimeout(() => { setSearchText(search.trim()); setPage(1) }, 250)

        return () => clearTimeout(timer)
    }, [search])

    useEffect(() => {
        function storageChanged() { setRecovery(savedOperations(accountId)) }

        window.addEventListener('storage', storageChanged)

        return () => { window.removeEventListener('storage', storageChanged); saveController.current?.abort() }
    }, [accountId])

    useEffect(() => {
        const controller = new AbortController()

        const operation = client.listRecords({ page, limit: 20, search: searchText, dateRange: 'all', status: 'active' }, controller.signal)

        operation.then((data) => { if (!controller.signal.aborted) setList({ key: listKey, ...data }) })
            .catch((error) => { if (!controller.signal.aborted) setList({ key: listKey, error }) })

        return () => controller.abort()
    }, [searchText, page, refresh, listKey])

    useEffect(() => {
        if (!selectedId) return

        const controller = new AbortController()

        const operation = client.record(selectedId, { signal: controller.signal }).then((record) => ({ record }))

        operation.then((data) => { if (!controller.signal.aborted) setDetail({ key: detailKey, ...data }) })
            .catch((error) => { if (!controller.signal.aborted) setDetail({ key: detailKey, error }) })

        return () => controller.abort()
    }, [selectedId, refresh, detailKey])

    function reload() {
        setStale(false)

        setRefresh((value) => value + 1)
    }

    async function check(intent) {
        if (inFlight.current) return

        inFlight.current = true

        const controller = new AbortController()

        saveController.current = controller

        setSaving(true)

        setNotice(null)

        const key = `les-return-operation:${encodeURIComponent(accountId)}:${intent.payload.operationId}`

        try {
            const result = await sendReturnOperation(intent, { getAccessToken: getIdToken, signal: controller.signal })

            controller.signal.throwIfAborted()

            try {
                clearReturnOperation(accountId, key)

                const label = { chemical: 'chemical usage', missing: 'missing flag', loss: 'loss resolution' }[intent.kind] ?? 'inspection'

                setNotice({ role: 'status', message: `${intent.reference}: ${label} saved. Booking state: ${result.bookingStatus}.` })
            } catch {
                setNotice({ role: 'alert', message: 'Save confirmed, but the browser could not clear its recovery copy. Checking the same operation again is safe.' })
            }

            setRecovery(savedOperations(accountId))

            setParams({ request: intent.requestId })

            reload()
        } catch (error) {
            if (controller.signal.aborted) return

            if (error.definitive) {
                try { clearReturnOperation(accountId, key) } catch { /* Keep the recovery panel if storage remains unavailable. */ }

                setRecovery(savedOperations(accountId))

                setStale(true)
            }

            setNotice({ role: 'alert', message: error.message, code: error.code })
        } finally {
            inFlight.current = false

            if (!controller.signal.aborted) setSaving(false)
        }
    }

    async function save(intent) {
        if (blocked || inFlight.current) return

        try {
            saveReturnOperation(accountId, intent)

            setRecovery(savedOperations(accountId))
        } catch {
            setNotice({ role: 'alert', message: 'Change was not sent: this browser could not save its recovery copy. Allow storage before saving.' })

            return
        }

        await check(intent)
    }

    function discard(key) {
        if (saving || !window.confirm('Discard this saved check? This does not undo any saved return, investigation, loss resolution or chemical usage. Review the current record before starting another save.')) return

        try {
            clearReturnOperation(accountId, key)

            setRecovery(savedOperations(accountId))

            setStale(true)

            setNotice({ role: 'status', message: 'Saved check discarded. Refresh and review the record before another save.' })
        } catch {
            setNotice({ role: 'alert', message: 'Unable to clear the saved check. Allow browser storage and retry.' })
        }
    }

    return <main className="staff-history-page staff-returns-page">
        <header className="staff-history-heading staff-history-title"><div><h1>Process returns</h1><p>Select a booking, inspect received items, and record the return.</p></div>
            <button type="button" className="staff-history-button" disabled={saving} onClick={reload}>Refresh returns</button></header>
        {notice && <p className={`staff-history-notice ${notice.role === 'alert' ? 'staff-history-error' : ''}`} role={notice.role}>{notice.message}</p>}
        {saving && <p role="status">Checking saved operation…</p>}
        {stale && <p className="staff-history-error" role="alert">Refresh returns and review the saved quantities before another save.</p>}
        {recovery.error && <div role="alert"><p>{recovery.error}</p><button className="staff-history-button" type="button" onClick={() => setRecovery(savedOperations(accountId))}>Retry saved checks</button></div>}
        {recovery.items.length > 0 && <section className="staff-history-notice" aria-label="Unconfirmed return operations"><h2>Unconfirmed return operations</h2>
            <p>A change may already be saved. Check its original operation before making another change.</p>
            {recovery.items.map((saved) => <div className="staff-recovery-row" key={saved.key}>
                {saved.intent ? <><strong>{saved.intent.reference}</strong><button type="button" className="staff-history-button" disabled={saving} onClick={() => check(saved.intent)}>Check saved operation</button></>
                    : <p>A saved operation is unreadable. Check the lab record before discarding it.</p>}
                <button type="button" className="staff-history-button" disabled={saving} onClick={() => discard(saved.key)}>Discard saved check</button>
            </div>)}
            {notice?.code === 'UNAUTHENTICATED' && <button className="staff-history-button" type="button" onClick={onSignIn}>Sign in again</button>}
        </section>}
        <div className="staff-returns-workspace">
            <aside className="staff-history-panel staff-return-queue" aria-label="Return queue">
                <div className="staff-return-queue-heading"><h2>Bookings awaiting return</h2>
                    <label>Find a booking<input maxLength={100} placeholder="Search student, item or request reference" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
                </div>
                {currentList?.error && <StaffReadError error={currentList.error} onRetry={reload} onSignIn={onSignIn} />}
                {!currentList && <p role="status">Loading return queue…</p>}
                {currentList?.items?.length === 0 && <p className="staff-history-feedback">No borrowed bookings match these filters.</p>}
                {currentList?.items?.map((item) => <button type="button" className={`staff-return-row ${item.id === selectedId ? 'selected' : ''}`} key={item.id}
                    disabled={saving} onClick={() => setParams({ request: item.id })}>
                    <strong>{item.borrower.name}</strong>
                    <span>{item.reference}</span>
                    <span>Borrowed / reconciliation pending</span>
                </button>)}
                <HistoryPagination page={page} total={currentList?.total ?? 0} limit={20} loading={!currentList} onPage={setPage} />
            </aside>
            <section className="staff-history-panel staff-return-detail" aria-label="Selected return">
                {!selectedId && <p>Select a borrowed booking.</p>}
                {selectedId && !currentDetail && <p role="status">Loading return details…</p>}
                {currentDetail?.error && <StaffReadError error={currentDetail.error} onRetry={reload} onSignIn={onSignIn} />}
                {record && <>
                    <div className="staff-history-title"><h2>Request {record.reference}</h2><StaffStatus record={record} /></div>
                    <RecordFields record={record} />
                    <InspectionForm key={`inspection:${record.id}:${record.updatedAt}`} record={record} blocked={blocked} onSave={save} />
                    <ChemicalForm key={`chemical:${record.id}:${record.updatedAt}`} record={record} blocked={blocked} onSave={save} />
                    <MissingEquipment key={`missing:${record.id}:${record.updatedAt}`} record={record} role={role} blocked={blocked} onSave={save} />
                    <Link className="staff-history-button" to={`/staff/records/${record.id}`}>View booking record</Link>
                </>}
            </section>
        </div>
    </main>
}

export default function StaffReturnsPage() {
    const { profile, session, signOut } = useAuth()

    const [error, setError] = useState('')

    async function signIn() {
        try { await signOut() } catch { setError('Unable to sign out. Retry; saved operations are kept.') }
    }

    return <>{error && <p role="alert">{error}<button type="button" onClick={signIn}>Sign in again</button></p>}
        <ReturnWorkspace key={`${profile.id}:${session?.access_token}`} accountId={profile.id} role={profile.role} onSignIn={signIn} /></>
}
