import { useEffect, useState } from 'react'

import { getIdToken } from '../auth/getIdToken.js'

import { readMissingEquipment, sameBookingVersion, missingIntent, lossIntent } from '../services/missingEquipment.js'

import { activityDate, quantityLabel } from '../student/home/requestActivity.js'

function MissingActions({ record, history, role, blocked, onSave }) {
    const [flagged, setFlagged] = useState({})

    const [losses, setLosses] = useState({})

    const [reason, setReason] = useState('')

    const [review, setReview] = useState(null)

    const [error, setError] = useState('')

    const lines = record.items.filter((item) => record.activity?.fulfillments.some((line) => line.request_item_id === item.id && line.is_returnable && line.qty_outstanding > 0))

    const unresolved = history.incidents.filter((incident) => incident.unresolved > 0)

    function prepare(event, kind) {
        event.preventDefault()

        try {
            const intent = kind === 'missing' ? missingIntent(record, history, flagged) : lossIntent(record, history, losses, reason)

            setReview(intent)

            setError('')
        } catch (error) {
            setError(error.message)
        }
    }

    function updateFlag(id, field, value) {
        setFlagged((saved) => ({ ...saved, [id]: { ...saved[id], [field]: value } }))
    }

    if (review) return <section className="staff-inspection-section" aria-label="Review missing-equipment change">
        <h4>{review.kind === 'loss' ? 'Confirm permanent loss' : 'Review missing-equipment flag'}</h4>
        <ul>{review.payload.items.map((line) => {
            const source = review.kind === 'loss' ? history.incidents.find((incident) => incident.id === line.missingIncidentId)
                : record.items.find((item) => item.id === line.requestItemId)

            return <li key={line.requestItemId ?? line.missingIncidentId}>{source.name}: {quantityLabel(line.quantity, source.unit)}{line.notes && <p>{line.notes}</p>}</li>
        })}</ul>
        {review.kind === 'loss' ? <><p>{review.payload.reason}</p><p>Loss reduces checked-out and total stock. It does not add available stock or record a physical return.</p></>
            : <p>This starts an investigation. The equipment remains outstanding and checked out until found or resolved as loss by an administrator.</p>}
        <div className="staff-form-actions">
            <button className="staff-history-button" type="button" disabled={blocked} onClick={() => setReview(null)}>Back to investigation</button>
            <button className="staff-history-button primary" type="button" disabled={blocked} onClick={() => onSave(review)}>{review.kind === 'loss' ? 'Confirm loss resolution' : 'Save missing flag'}</button>
        </div>
    </section>

    return <>
        {error && <p className="staff-history-error" role="alert">{error}</p>}
        {lines.length > 0 && <form onSubmit={(event) => prepare(event, 'missing')} aria-label="Flag missing equipment">
            <h4>Flag equipment for investigation</h4>
            <fieldset disabled={blocked}>
                <div className="staff-history-scroll"><table className="staff-history-table staff-inspection-table">
                    <thead><tr><th>Equipment</th><th>Not yet flagged</th><th>Flag quantity</th><th>Investigation notes</th></tr></thead>
                    <tbody>{lines.map((item) => {
                        const outstanding = record.activity.fulfillments.find((line) => line.request_item_id === item.id).qty_outstanding

                        const alreadyFlagged = history.balances.find((line) => line.requestItemId === item.id)?.unresolved ?? 0

                        return <tr key={item.id}><td>{item.name}</td><td>{quantityLabel(Math.max(0, outstanding - alreadyFlagged), item.unit)}</td>
                            <td><input type="number" min="0" step={item.unit === 'pcs' ? '1' : '0.01'} aria-label={`Missing quantity for ${item.name}`}
                                value={flagged[item.id]?.quantity ?? '0'} onFocus={(event) => event.target.select()}
                                onBlur={(event) => { if (!event.target.value) updateFlag(item.id, 'quantity', '0') }}
                                onChange={(event) => updateFlag(item.id, 'quantity', event.target.value)} /></td>
                            <td><input maxLength={2000} aria-label={`Investigation notes for ${item.name}`} value={flagged[item.id]?.notes ?? ''}
                                onChange={(event) => updateFlag(item.id, 'notes', event.target.value)} /></td></tr>
                    })}</tbody>
                </table></div>
                <div className="staff-form-actions"><button className="staff-history-button" type="submit">Review missing flag</button></div>
            </fieldset>
        </form>}
        {role === 'admin' && unresolved.length > 0 && <form onSubmit={(event) => prepare(event, 'loss')} aria-label="Resolve missing equipment as loss">
            <h4>Administrator loss resolution</h4>
            <fieldset disabled={blocked}>
                <div className="staff-history-scroll"><table className="staff-history-table staff-inspection-table">
                    <thead><tr><th>Incident / equipment</th><th>Unresolved</th><th>Loss quantity</th></tr></thead>
                    <tbody>{unresolved.map((incident) => <tr key={incident.id}><td>{incident.name}<small> · {incident.id}</small></td>
                        <td>{quantityLabel(incident.unresolved, incident.unit)}</td><td><input type="number" min="0" step={incident.unit === 'pcs' ? '1' : '0.01'}
                            aria-label={`Loss quantity for incident ${incident.id}`} value={losses[incident.id] ?? '0'}
                            onFocus={(event) => event.target.select()}
                            onBlur={(event) => { if (!event.target.value) setLosses((saved) => ({ ...saved, [incident.id]: '0' })) }}
                            onChange={(event) => setLosses((saved) => ({ ...saved, [incident.id]: event.target.value }))} /></td></tr>)}</tbody>
                </table></div>
                <label className="staff-remarks">Reason for loss resolution<textarea rows={2} required maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
                <div className="staff-form-actions"><button className="staff-history-button" type="submit">Review loss resolution</button></div>
            </fieldset>
        </form>}
    </>
}

export default function MissingEquipment({ record, staff = true, role, blocked = false, onSave }) {
    const [page, setPage] = useState(1)

    const [refresh, setRefresh] = useState(0)

    const [state, setState] = useState(null)

    const at = record.snapshot?.at ?? null

    const key = JSON.stringify([record.id, record.updatedAt, page, at, refresh])

    const current = state?.key === key ? state : null

    const history = current?.history

    const matching = history && sameBookingVersion(record.updatedAt, history.updatedAt)

    useEffect(() => {
        const controller = new AbortController()

        readMissingEquipment(record.id, { staff, page, at, getAccessToken: getIdToken, signal: controller.signal })
            .then((history) => { if (!controller.signal.aborted) setState({ key, history }) })
            .catch((error) => { if (!controller.signal.aborted) setState({ key, error: error.message }) })

        return () => controller.abort()
    }, [record.id, record.updatedAt, staff, page, at, refresh, key])

    return <section className={staff ? 'staff-inspection-section' : 'student-inspection-history'} aria-label="Missing-equipment investigation">
        <h3>Missing-equipment investigation</h3>
        {onSave && <p>Equipment that is not handed over stays outstanding. Flag it only when an investigation is needed. Record found equipment in the normal Good / Damaged return form above.</p>}
        {!current && <p role="status">Loading investigation history…</p>}
        {current?.error && <><p role="alert">{current.error}</p><button type="button" className="staff-history-button" onClick={() => setRefresh((value) => value + 1)}>Retry investigation history</button></>}
        {history && <>
            {!history.incidents.length && <p>No missing-equipment incidents recorded.</p>}
            {history.incidents.map((incident) => <article key={incident.id}>
                <h4>{incident.name}</h4>
                <p>Flagged: {quantityLabel(incident.flagged, incident.unit)} · Found: {quantityLabel(incident.found, incident.unit)} · Loss resolved: {quantityLabel(incident.loss, incident.unit)} · Unresolved: {quantityLabel(incident.unresolved, incident.unit)}</p>
                <p>{activityDate(incident.createdAt)} — {incident.actor}: {incident.notes}</p>
                <ol>{incident.resolutions.map((entry) => <li key={entry.id}>{activityDate(entry.createdAt)} — {entry.actor}: {quantityLabel(entry.quantity, incident.unit)} {entry.outcome === 'loss' ? 'resolved as loss' : `found, returned ${entry.outcome}`}<p>{entry.reason}</p></li>)}</ol>
                {incident.resolutionCount > incident.resolutions.length && <p>Showing the latest 20 resolutions. Totals include all resolutions{at ? ' up to this snapshot' : ''}.</p>}
            </article>)}
            {history.total > 20 && <nav aria-label="Investigation history pages" className="staff-form-actions">
                <button className="staff-history-button" type="button" disabled={page === 1 || blocked} onClick={() => setPage((value) => value - 1)}>Previous incidents</button>
                <span>Page {page} of {Math.ceil(history.total / 20)}</span>
                <button className="staff-history-button" type="button" disabled={page * 20 >= history.total || blocked} onClick={() => setPage((value) => value + 1)}>Next incidents</button>
            </nav>}
            {!matching && !at && <p role="alert">This booking changed. Refresh {onSave ? 'returns' : 'the request or record'} to load matching balances{onSave ? ' before flagging equipment or resolving loss' : ''}.</p>}
            {onSave && !at && ['claimed', 'return_pending'].includes(record.statusKey) && <MissingActions key={key} record={record} history={history} role={role} blocked={blocked || !matching} onSave={onSave} />}
        </>}
    </section>
}
