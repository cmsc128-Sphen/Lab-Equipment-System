import { useEffect, useRef, useState } from 'react'

import { Link } from 'react-router'

import { useAuth } from '../auth/AuthContext.js'

import { getIdToken } from '../auth/getIdToken.js'

import { clearCorrection, correctionIntent, createConditionHistoryClient, readCorrection, saveCorrection } from '../services/conditionHistory.js'

import { activityDate, quantityLabel } from '../student/home/requestActivity.js'

import InventoryDialog from './InventoryDialog.jsx'

import './adminInventory.css'

const client = createConditionHistoryClient({ getAccessToken: getIdToken })

function CorrectionDialog({ record, usage, revision, accountId, saved, onClose, onSuccess }) {
    const [used, setUsed] = useState(String((revision?.used ?? 0) / 100))

    const [discarded, setDiscarded] = useState(String((revision?.discarded ?? 0) / 100))

    const [reason, setReason] = useState('')

    const [intent, setIntent] = useState(saved ?? null)

    const [review, setReview] = useState(Boolean(saved))

    const [unknown, setUnknown] = useState(Boolean(saved))

    const [busy, setBusy] = useState(false)

    const [error, setError] = useState('')

    const [rejected, setRejected] = useState(false)

    const inFlight = useRef(false)

    function prepare() {
        try {
            setIntent(correctionIntent(record.id, usage, used, discarded, reason))

            setError('')

            setReview(true)
        } catch (failure) { setError(failure.message) }
    }

    async function confirm() {
        if (inFlight.current) return

        inFlight.current = true

        setBusy(true)

        setError('')

        try {
            saveCorrection(accountId, intent)

            setUnknown(true)

            await client.correct(intent)

            clearCorrection(accountId, record.id)

            onSuccess()
        } catch (failure) {
            if (failure.definitive) {
                try { clearCorrection(accountId, record.id); setRejected(true); setUnknown(false) }
                catch { setUnknown(true) }
            }

            setError(failure.message)
        } finally {
            inFlight.current = false

            setBusy(false)
        }
    }

    const item = record.items.find((line) => line.id === usage?.request_item_id)

    return <div className="admin-inventory-page staff-condition-controls"><InventoryDialog title={review ? 'Review chemical correction' : 'Correct chemical usage'} busy={busy} onClose={onClose}>
        <p className="ai-modal-item">{item?.name ?? 'Saved chemical usage correction'}</p>
        <p className="ai-modal-meta">{record.reference} · Original usage and revisions remain in history.</p>
        {error && <p role="alert" className="ai-modal-banner ai-modal-banner-error">{error}</p>}
        {unknown && <p role="status" className="ai-modal-banner ai-modal-banner-warn">Check the original operation to confirm whether it was saved.</p>}
        {!review ? <div className="ai-modal-fields">
            <p>Issued: {quantityLabel(usage.qty_issued, usage.unit)}. Correction does not return chemicals to available stock.</p>
            <div className="ai-modal-row">
                <label className="ai-field"><span>Used ({usage.unit})</span><input type="number" min="0" step="0.01" value={used} onChange={(event) => setUsed(event.target.value)} /></label>
                <label className="ai-field"><span>Discarded ({usage.unit})</span><input type="number" min="0" step="0.01" value={discarded} onChange={(event) => setDiscarded(event.target.value)} /></label>
            </div>
            <label className="ai-field"><span>Reason for correction</span><textarea maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        </div> : <dl className="ai-facts">
            <div><dt>Used</dt><dd>{quantityLabel(intent.payload.used, usage?.unit ?? item?.unit ?? 'units')}</dd></div>
            <div><dt>Discarded</dt><dd>{quantityLabel(intent.payload.discarded, usage?.unit ?? item?.unit ?? 'units')}</dd></div>
            <div><dt>Reason</dt><dd>{intent.payload.reason}</dd></div>
        </dl>}
        {rejected && <p>Close and refresh this history before reviewing a new correction.</p>}
        <div className="ai-modal-actions">
            <button className="ai-action" type="button" disabled={busy} onClick={review && !unknown && !rejected ? () => setReview(false) : onClose}>{review && !unknown && !rejected ? 'Back' : 'Close'}</button>
            {!rejected && <button className="ai-button" type="button" disabled={busy} onClick={review ? confirm : prepare}>{busy ? 'Saving…' : unknown ? 'Check saved correction' : review ? 'Confirm correction' : 'Review correction'}</button>}
        </div>
    </InventoryDialog></div>
}

export default function ConditionHistory({ record, onChanged }) {
    const { profile } = useAuth()

    const [result, setResult] = useState(null)

    const [refresh, setRefresh] = useState(0)

    const [selected, setSelected] = useState(null)

    const [recovery, setRecovery] = useState(() => {
        try { return { intent: readCorrection(profile.id, record.id) } }
        catch (error) { return { error: error.message } }
    })

    const cutoff = record.snapshot?.at

    useEffect(() => {
        const controller = new AbortController()

        client.read(record.id, cutoff, controller.signal).then((data) => {
            if (!controller.signal.aborted) setResult({ data })
        }).catch((error) => { if (!controller.signal.aborted) setResult({ error: error.message }) })

        return () => controller.abort()
    }, [record.id, record.updatedAt, cutoff, refresh])

    const data = result?.data

    const actor = (id) => {
        const person = data?.actors.find((entry) => entry.id === id)

        return person ? `${person.first_name} ${person.last_name}` : 'Lab staff'
    }

    return <section className="staff-record-history" aria-label="Condition and chemical history"><h3>Condition and chemical history</h3>
        {!result && <p role="status">Loading condition history…</p>}
        {result?.error && <><p role="alert">{result.error}</p><button className="staff-history-button" type="button" onClick={() => setRefresh((value) => value + 1)}>Retry condition history</button></>}
        {recovery.error && <p role="alert">{recovery.error}</p>}
        {data && <>
            {data.truncated && <p className="staff-history-notice">Showing the latest 50 events in each history. Earlier entries may not be shown.</p>}
            {data.damage.length === 0 && data.usages.length === 0 && <p>No damage or chemical usage recorded.</p>}
            {data.damage.map((incident) => <div className="staff-condition-entry" key={incident.id}>
                <strong>{quantityLabel(incident.qty_damaged, incident.unit)} damaged · {incident.source?.return_no}</strong>
                <p>{incident.notes || 'No inspection notes'} · {activityDate(incident.created_at)}</p>
                <Link to="/inventory/admin/items">View inventory for repair or disposal</Link>
                <ol>{data.resolutions.filter((entry) => entry.incident_id === incident.id).map((entry) => <li key={entry.id}>
                    {entry.action === 'repair' ? 'Repaired' : 'Disposed'} {quantityLabel(entry.quantity, incident.unit)} · {actor(entry.actor_id)} · {activityDate(entry.created_at)}<p>{entry.reason}</p>
                </li>)}</ol>
            </div>)}
            {data.usages.map((usage) => {
                const revisions = data.revisions.filter((entry) => entry.usage_id === usage.id)

                const active = revisions.find((entry) => entry.id === usage.active_revision_id)

                const item = record.items.find((line) => line.id === usage.request_item_id)

                return <div className="staff-condition-entry" key={usage.id}><h4>{item?.name ?? 'Chemical usage'}</h4>
                    <p>Issued {quantityLabel(usage.qty_issued, usage.unit)} · Usage recorded {activityDate(usage.created_at)}</p>
                    <ol>{revisions.map((revision) => <li key={revision.id}>{quantityLabel(revision.used, usage.unit)} used · {quantityLabel(revision.discarded, usage.unit)} discarded
                        <p>{actor(revision.actor_id)} · {activityDate(revision.created_at)} · {revision.reason || 'Initial reconciliation'}</p>
                    </li>)}</ol>
                    {!cutoff && profile.role === 'admin' && active && !recovery.error && !recovery.intent && <button type="button" className="staff-history-button" onClick={() => setSelected({ usage, revision: active })}>Correct chemical usage</button>}
                </div>
            })}
            {!cutoff && recovery.intent && profile.role === 'admin' && <button className="staff-history-button" type="button" onClick={() => setSelected({ saved: recovery.intent, usage: data.usages.find((entry) => entry.id === recovery.intent.usageId) })}>Check saved correction</button>}
        </>}
        {selected && <CorrectionDialog record={record} accountId={profile.id} {...selected}
            saved={recovery.intent ?? selected.saved} onClose={() => {
                setSelected(null)

                try { setRecovery({ intent: readCorrection(profile.id, record.id) }) }
                catch (error) { setRecovery({ error: error.message }) }
            }}
            onSuccess={() => { setSelected(null); setRecovery({ intent: null }); setRefresh((value) => value + 1); onChanged() }} />}
    </section>
}
