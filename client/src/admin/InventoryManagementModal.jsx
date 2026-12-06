import { useEffect, useRef, useState } from 'react'

import { useAuth } from '../auth/AuthContext.js'

import { getIdToken } from '../auth/getIdToken.js'

import { measuredQuantity } from '../services/returnOperations.js'

import { clearInventoryOperation, createInventoryManagementClient, readInventoryOperation, saveInventoryOperation } from '../services/inventoryManagement.js'

import { formatQuantity } from './adminInventoryFilters.js'

import InventoryDialog from './InventoryDialog.jsx'

const client = createInventoryManagementClient({ getAccessToken: getIdToken })

export default function InventoryManagementModal({ item, kind, onClose, onSuccess }) {
    const { profile } = useAuth()

    const [saved] = useState(() => {
        try { return { intent: readInventoryOperation(profile.id, item.id) } }
        catch (error) { return { error: error.message } }
    })

    const [intent, setIntent] = useState(saved.intent ?? null)

    const [step, setStep] = useState(saved.intent ? 'review' : 'edit')

    const [result, setResult] = useState(null)

    const [incidentPage, setIncidentPage] = useState(1)

    const [incidentId, setIncidentId] = useState('')

    const [action, setAction] = useState('repair')

    const [quantity, setQuantity] = useState('0')

    const [isRationed, setIsRationed] = useState(item.isRationed)

    const [limit, setLimit] = useState(item.rationLimit == null ? '' : String(item.rationLimit / 100))

    const [note, setNote] = useState(item.rationNote ?? '')

    const [reason, setReason] = useState('')

    const [error, setError] = useState(saved.error ?? '')

    const [busy, setBusy] = useState(false)

    const inFlight = useRef(false)

    const effectiveKind = intent?.kind ?? kind

    const show = (value) => formatQuantity(value, 100, item.unit)

    useEffect(() => {
        if (effectiveKind !== 'damage') return

        const controller = new AbortController()

        client.damage(item.id, incidentPage, controller.signal).then((data) => {
            if (!controller.signal.aborted) setResult({ page: incidentPage, ...data })
        }).catch((failure) => { if (!controller.signal.aborted) setResult({ page: incidentPage, error: failure.message }) })

        return () => controller.abort()
    }, [item.id, incidentPage, effectiveKind])

    const incident = result?.incidents?.find((row) => row.id === incidentId)

    function review() {
        try {
            if (!reason.trim()) throw new Error('Enter a reason for this change.')

            const payload = { operationId: crypto.randomUUID(), expectedUpdatedAt: item.updatedAt, reason: reason.trim() }

            if (kind === 'active') payload.isActive = !item.isActive

            if (kind === 'rationing') {
                if (isRationed && !note.trim()) throw new Error('Enter a student-visible policy note before enabling rationing.')

                const rationLimit = isRationed && limit.trim() ? measuredQuantity(limit, item.unit) : null

                if (rationLimit === 0) throw new Error('A ration limit must be greater than zero, or leave it empty for staff allocation.')

                Object.assign(payload, { isRationed, rationLimit, rationNote: isRationed ? note.trim() : '' })
            }

            if (kind === 'damage') {
                const amount = measuredQuantity(quantity, item.unit)

                if (!incident || amount <= 0 || amount > incident.qty_unresolved) throw new Error('Select a damage incident and enter a positive quantity within its unresolved balance.')

                Object.assign(payload, { action, quantity: amount, expectedUpdatedAt: incident.updated_at, expectedItemUpdatedAt: item.updatedAt })
            }

            setIntent({ kind, itemId: item.id, ...(kind === 'damage' ? { incidentId } : {}), payload })

            setError('')

            setStep('review')
        } catch (failure) { setError(failure.message) }
    }

    async function save() {
        if (inFlight.current || !intent || saved.error) return

        inFlight.current = true

        setBusy(true)

        setError('')

        let persisted = false

        try {
            saveInventoryOperation(profile.id, intent)

            persisted = true

            setStep('uncertain')

            await client.send(intent)

            clearInventoryOperation(profile.id, item.id)

            onSuccess()
        } catch (failure) {
            if (failure.definitive) {
                try {
                    clearInventoryOperation(profile.id, item.id)

                    setStep('rejected')
                } catch { setStep('uncertain') }
            } else if (!persisted) setStep('review')

            setError(failure.message)
        } finally {
            inFlight.current = false

            setBusy(false)
        }
    }

    const title = effectiveKind === 'active' ? `${(intent?.payload.isActive ?? !item.isActive) ? 'Reactivate' : 'Retire'} inventory item`
        : effectiveKind === 'rationing' ? 'Rationing settings' : 'Repair or dispose of equipment'

    const body = intent?.payload

    return <InventoryDialog title={step === 'review' ? `Review ${effectiveKind === 'damage' ? body.action : 'inventory change'}` : title} onClose={onClose} busy={busy}>
        <p className="ai-modal-item">{item.name}</p>
        <p className="ai-modal-meta">{item.code} · {item.unit}</p>
        {error && <p className="ai-modal-banner ai-modal-banner-error" role="alert">{error}</p>}
        {step === 'uncertain' && <p role="status" className="ai-modal-banner ai-modal-banner-warn">The save may already be complete. Check the same operation before making another change.</p>}
        {step === 'rejected' ? <p>The change was rejected. Close this dialog and refresh the item before reviewing a new change.</p> : step === 'edit' ? <div className="ai-modal-fields">
            {kind === 'active' && <p>{item.isActive ? 'Retired items are hidden from new student bookings. Existing requests, returns and records are preserved.' : 'Students can find this item again. Only healthy available stock can be requested.'}</p>}
            {kind === 'damage' && <>
                <label className="ai-field"><span>Damage incident</span><select value={incidentId} onChange={(event) => setIncidentId(event.target.value)}>
                    <option value="">Choose an unresolved incident</option>
                    {result?.page === incidentPage && result.incidents?.filter((row) => row.qty_unresolved > 0).map((row) => <option key={row.id} value={row.id}>{row.source?.return_no} · {show(row.qty_unresolved)} unresolved</option>)}
                </select></label>
                {!result || result.page !== incidentPage ? <p role="status">Loading incidents…</p> : result.error ? <p role="alert">{result.error}</p> : <div className="ai-inline-actions">
                    <button type="button" className="ai-action" disabled={incidentPage === 1} onClick={() => { setIncidentId(''); setIncidentPage((page) => page - 1) }}>Previous incidents</button>
                    <span>Page {incidentPage} · {result.total} incidents</span>
                    <button type="button" className="ai-action" disabled={incidentPage * 20 >= result.total} onClick={() => { setIncidentId(''); setIncidentPage((page) => page + 1) }}>Next incidents</button>
                </div>}
                {incident && <p>{incident.notes || 'No line notes'} · <a href={`/staff/records/${incident.source?.request_id}`}>View source booking</a></p>}
                <div className="ai-modal-row">
                    <label className="ai-field"><span>Inspection result</span><select value={action} onChange={(event) => setAction(event.target.value)}><option value="repair">Passed — return to available stock</option><option value="dispose">Unsafe — record disposal</option></select></label>
                    <label className="ai-field"><span>Quantity ({item.unit})</span><input type="number" min="0" step={item.unit === 'pcs' ? '1' : '0.01'} value={quantity} onChange={(event) => setQuantity(event.target.value)} /></label>
                </div>
            </>}
            {kind === 'rationing' && <>
                <div className="ai-modal-row">
                    <label className="ai-field"><span>Rationing</span><select value={isRationed ? 'on' : 'off'} onChange={(event) => setIsRationed(event.target.value === 'on')}><option value="off">Off</option><option value="on">On</option></select></label>
                    <label className="ai-field"><span>Maximum per booking ({item.unit})</span><input type="number" min="0" step={item.unit === 'pcs' ? '1' : '0.01'} placeholder="Staff allocation; no fixed cap" disabled={!isRationed} value={limit} onChange={(event) => setLimit(event.target.value)} /></label>
                </div>
                <label className="ai-field"><span>Policy note</span><input maxLength={1000} disabled={!isRationed} value={note} onChange={(event) => setNote(event.target.value)} /></label>
                <p className="ai-modal-meta">Existing approved allocations stay unchanged.</p>
            </>}
            <label className="ai-field"><span>{kind === 'damage' ? 'Repair / inspection reason' : 'Reason'}</span><textarea maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        </div> : <div className="ai-modal-fields">
            <dl className="ai-facts">
                <div><dt>Action</dt><dd>{effectiveKind === 'active' ? body.isActive ? 'Reactivate item' : 'Retire item' : effectiveKind === 'rationing' ? body.isRationed ? 'Enable rationing' : 'Disable rationing' : body.action === 'repair' ? 'Verified repair' : 'Disposal'}</dd></div>
                {effectiveKind === 'damage' && <><div><dt>Quantity</dt><dd>{show(body.quantity)}</dd></div><div><dt>Stock effect</dt><dd>{body.action === 'repair' ? `${show(body.quantity)} moves from damaged to available` : `${show(body.quantity)} removed from damaged and total; no availability credit`}</dd></div></>}
                {effectiveKind === 'rationing' && <><div><dt>Limit per booking</dt><dd>{body.rationLimit == null ? 'Staff allocation' : show(body.rationLimit)}</dd></div><div><dt>Policy note</dt><dd>{body.rationNote || '—'}</dd></div></>}
                <div><dt>Reason</dt><dd>{body.reason}</dd></div>
            </dl>
        </div>}
        <div className="ai-modal-actions">
            <button type="button" className="ai-action" disabled={busy} onClick={step === 'review' && !saved.intent ? () => { setIntent(null); setStep('edit') } : onClose}>{step === 'review' && !saved.intent ? 'Back' : step === 'edit' ? 'Cancel' : 'Close'}</button>
            {step !== 'rejected' && <button type="button" className="ai-button" disabled={busy || Boolean(saved.error)} onClick={step === 'edit' ? review : save}>{busy ? 'Saving…' : step === 'edit' ? 'Review changes' : step === 'uncertain' || saved.intent ? 'Check saved change' : 'Confirm change'}</button>}
        </div>
    </InventoryDialog>
}
