import { useEffect, useState } from 'react'

import { getIdToken } from '../auth/getIdToken.js'

import { createInventoryManagementClient } from '../services/inventoryManagement.js'

import { formatQuantity } from './adminInventoryFilters.js'

import InventoryDialog from './InventoryDialog.jsx'

const client = createInventoryManagementClient({ getAccessToken: getIdToken })

function historyValue(field, value, unit) {
    if (value == null || value === '') return '—'

    if (typeof value === 'boolean') return value ? 'Yes' : 'No'

    if (Array.isArray(value)) return value.join(', ')

    if (typeof value === 'number' && ['available', 'reserved', 'checked_out', 'checkedOut', 'unusable', 'total', 'lowStockThreshold', 'low_stock_threshold', 'rationLimit', 'ration_limit'].includes(field)) {
        return formatQuantity(value, 100, unit)
    }

    return String(value)
}

export default function InventoryDetails({ item, onClose, onAction, notice }) {
    const [history, setHistory] = useState(null)

    const [page, setPage] = useState(1)

    const [showHistory, setShowHistory] = useState(false)

    const [refresh, setRefresh] = useState(0)

    useEffect(() => {
        if (!showHistory) return

        const controller = new AbortController()

        client.audit(item.id, page, controller.signal).then((result) => {
            if (!controller.signal.aborted) setHistory({ ...result, page })
        }).catch((error) => { if (!controller.signal.aborted) setHistory({ page, error: error.message }) })

        return () => controller.abort()
    }, [item.id, item.updatedAt, page, showHistory, refresh])

    const show = (value) => formatQuantity(value, item.quantityScale, item.unit)

    return <InventoryDialog title={item.name} onClose={onClose} wide>
        <p className="ai-modal-meta">{item.code} · {item.type} · Unit: {item.unit}</p>
        {notice && <p role="status" className="ai-student-note">{notice}</p>}
        <div className="ai-balances">{Object.entries({ 'Good, available': item.stock.available, Reserved: item.stock.reserved, Borrowed: item.stock.checkedOut, Damaged: item.stock.unusable, 'Total on record': Object.values(item.stock).reduce((sum, value) => sum + value, 0) }).map(([label, amount]) => <div key={label} className="ai-balance"><span>{label}</span><strong>{show(amount)}</strong></div>)}</div>
        {item.isActive && <p className="ai-student-note">Students can borrow up to {show(item.stock.available)}. Reserved, borrowed and damaged units are excluded.</p>}
        <dl className="ai-facts">
            <div><dt>Category</dt><dd>{item.categoryName}</dd></div><div><dt>Type / unit</dt><dd>{item.type} · {item.unit}</dd></div>
            <div><dt>Location</dt><dd>{item.location || '—'}</dd></div><div><dt>Specification</dt><dd>{item.specification || '—'}</dd></div>
            <div><dt>Low-stock threshold</dt><dd>{show(item.lowStockThreshold)}</dd></div><div><dt>Catalogue state</dt><dd>{item.isActive ? 'Active' : 'Retired'}</dd></div>
            <div><dt>Rationing</dt><dd>{item.isRationed ? item.rationLimit == null ? 'Staff allocation' : `${show(item.rationLimit)} per booking` : 'Off'}{item.rationNote && <p>{item.rationNote}</p>}</dd></div>
            <div><dt>Tags</dt><dd>{item.tags.join(', ') || '—'}</dd></div>
        </dl>
        <div className="ai-inline-actions">
            <button className="ai-button" type="button" onClick={() => onAction('edit')}>Edit details</button>
            {item.isActive && <button className="ai-button" type="button" onClick={() => onAction('adjust')}>Adjust stock</button>}
        </div>
        <div className="ai-inline-actions">
            <button className="ai-action" type="button" onClick={() => onAction('active')}>{item.isActive ? 'Retire item' : 'Reactivate item'}</button>
            {item.type === 'equipment' && <button className="ai-action" type="button" onClick={() => onAction('damage')}>Repair / dispose</button>}
            <button className="ai-action" type="button" onClick={() => onAction('rationing')}>Rationing</button>
            <button className="ai-action" type="button" onClick={() => setShowHistory((value) => !value)}>{showHistory ? 'Hide history' : 'View history'}</button>
        </div>
        {showHistory && <section className="ai-history" aria-label="Inventory history"><h3>Inventory history</h3>
            {!history || history.page !== page ? <p role="status">Loading history…</p> : history.error ? <><p role="alert">{history.error}</p><button className="ai-action" type="button" onClick={() => setRefresh((value) => value + 1)}>Retry history</button></> : <>
                {history.entries?.length === 0 && <p>No management events recorded.</p>}
                <ul>{history.entries?.map((entry) => <li key={entry.id}><strong>{entry.action.replaceAll('_', ' ')}</strong> · {entry.actor_name}<span>{new Date(entry.created_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}</span><p>{entry.reason || 'No reason recorded'}</p>
                    <details><summary>View changes</summary><div className="ai-table-scroll"><table className="ai-table"><thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>
                        {[...new Set([...Object.keys(entry.before_state ?? {}), ...Object.keys(entry.after_state ?? {})])].map((field) => <tr key={field}><th>{field.replaceAll('_', ' ').replace(/([a-z])([A-Z])/g, '$1 $2')}</th><td>{historyValue(field, entry.before_state?.[field], entry.unit)}</td><td>{historyValue(field, entry.after_state?.[field], entry.unit)}</td></tr>)}
                    </tbody></table></div></details></li>)}</ul>
                <div className="ai-inline-actions"><button className="ai-action" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous history</button><span>Page {page} · {history.total} events</span><button className="ai-action" disabled={page * 20 >= history.total} onClick={() => setPage((value) => value + 1)}>Next history</button></div>
            </>}
        </section>}
        <div className="ai-modal-actions"><button className="ai-action" type="button" onClick={onClose}>Close</button></div>
    </InventoryDialog>
}
