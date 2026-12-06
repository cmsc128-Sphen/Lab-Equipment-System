import { useEffect, useMemo, useRef, useState } from 'react'

import { getIdToken } from '../auth/getIdToken.js'

import { useAuth } from '../auth/AuthContext.js'

import { clearAdjustmentDraft, readAdjustmentDraft, saveAdjustmentDraft } from '../services/inventoryAdjustmentDraft.js'

import { readEditDraft, saveEditDraft, clearEditDraft } from '../services/inventoryEditDraft.js'

import {
  clearInventoryLifecycleDraft,
  readInventoryLifecycleDraft,
  saveInventoryLifecycleDraft,
} from '../services/inventoryLifecycleDraft.js'

import { createAdminInventoryClient } from '../services/adminInventory.js'

import { getInventoryState } from '../student/inventory/inventoryState.js'

import {
  filterAdminItems,
  formatQuantity,
  getItemStatus,
  isReturnable,
  itemStatuses,
  pageNumbers,
  paginate,
  rowAction,
  statusLabels,
} from './adminInventoryFilters.js'

import './adminInventory.css'

const PAGE_SIZE = 10

const inventoryClient = createAdminInventoryClient({ getAccessToken: getIdToken })

const capitalize = (value) => value.charAt(0).toUpperCase() + value.slice(1)

function StatusPill({ status }) {
  return (
    <span className={`ai-status ai-status-${status.replaceAll('_', '-')}`}>
      <span aria-hidden="true">ⓘ</span> {statusLabels[status]}
    </span>
  )
}

function Balance({ label, value, tone }) {
  return (
    <div className={`ai-balance ${tone ?? ''}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function ItemDetail({ item, audit, auditState, onClose, onEdit, onRationing, onCatalogueState, onRefreshAudit }) {
  const { available, reserved, checkedOut, unusable } = item.stock
  const total = available + reserved + checkedOut + unusable
  const show = (amount) => formatQuantity(amount, item.quantityScale, item.unit)

  return (
    <section aria-label="Selected item details" className="ai-detail">
      <div className="ai-detail-heading">
        <div>
          <h2>{item.name}</h2>
          <p>{item.code}</p>
        </div>
        <div className="ai-detail-side">
          <StatusPill status={getItemStatus(item)} />
          <button className="ai-action" onClick={onEdit} type="button">Edit details</button>
          <button className="ai-action" onClick={onRationing} type="button">Rationing policy</button>
          <button className="ai-action" onClick={onCatalogueState} type="button">
            {item.isActive ? 'Retire item' : 'Reactivate item'}
          </button>
          <button className="ai-action" onClick={onClose} type="button">Close</button>
        </div>
      </div>

      <div className="ai-balances">
        <Balance label="Good, available" value={show(available)} />
        <Balance label="Reserved" value={show(reserved)} />
        <Balance label="Borrowed" value={isReturnable(item) ? show(checkedOut) : 'Not returnable'} />
        <Balance label="Damaged" tone={unusable > 0 ? 'ai-balance-damaged' : ''} value={show(unusable)} />
        <Balance label="Total on record" value={show(total)} />
      </div>

      {item.isActive && (
        <p className="ai-student-note">
          Students can borrow up to <strong>{show(available)}</strong>. Reserved, borrowed and damaged
          units are never offered to students.
        </p>
      )}

      <dl className="ai-facts">
        <div><dt>Category</dt><dd>{item.categoryName}</dd></div>
        <div><dt>Type</dt><dd>{item.type}</dd></div>
        <div><dt>Unit</dt><dd>{item.unit}</dd></div>
        <div><dt>Low-stock threshold</dt><dd>{show(item.lowStockThreshold)}</dd></div>
        <div><dt>Location</dt><dd className="ai-plain">{item.location || '—'}</dd></div>
        <div><dt>Specification</dt><dd className="ai-plain">{item.specification || '—'}</dd></div>
        <div><dt>Tags</dt><dd className="ai-plain">{item.tags?.length ? item.tags.join(', ') : '—'}</dd></div>
        <div><dt>Rationing</dt><dd className="ai-plain">{item.rationed ? 'Rationed' : 'Not rationed'}</dd></div>
        <div><dt>Per-request limit</dt><dd>{item.rationed && item.rationLimit != null ? show(item.rationLimit) : 'No cap'}</dd></div>
        <div><dt>Student explanation</dt><dd className="ai-plain">{item.rationed ? (item.rationExplanation || '—') : '—'}</dd></div>
        <div><dt>Catalogue state</dt><dd>{item.isActive ? 'Active' : 'Retired'}</dd></div>
      </dl>

      <div className="ai-incidents">
        <h3>Damage incidents</h3>
        <p>Not connected yet. Incident history will come from the return-inspection work (S4-27 and S4-29).</p>
      </div>

      <section aria-label="Inventory audit history" className="ai-audit">
        <div className="ai-audit-heading">
          <h3>Recent history</h3>
          <button className="ai-action" onClick={onRefreshAudit} type="button" disabled={auditState.loading}>
            {auditState.loading ? 'Refreshing...' : 'Refresh history'}
          </button>
        </div>
        {auditState.loading && <p role="status">Loading inventory history...</p>}
        {auditState.error && <p className="ai-message-error" role="alert">{auditState.error}</p>}
        {!auditState.loading && !auditState.error && audit.length === 0 && <p>No inventory history is available yet.</p>}
        {!auditState.loading && !auditState.error && audit.length > 0 && (
          <>
            <ol>
              {audit.map((entry) => (
                <li key={entry.id}>
                  <div>
                    <strong>{capitalize(entry.action.replaceAll('_', ' '))}</strong>
                    <time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString()}</time>
                  </div>
                  <p>{entry.actor_name} · {entry.reason}</p>
                </li>
              ))}
            </ol>
            {auditState.total > audit.length && <small>Showing the latest {audit.length} of {auditState.total} events.</small>}
          </>
        )}
      </section>
    </section>
  )
}

function AdjustStockModal({ item, onClose, onSuccess }) {
  const { profile } = useAuth()

  const [saved] = useState(() => {
    try {
      return { draft: readAdjustmentDraft(profile.id, item.id), error: '' }
    } catch {
      return { draft: null, error: 'Saved adjustment could not be read. Reconcile its outcome before making another change.' }
    }
  })

  const intent = useRef(saved.draft)

  const inFlight = useRef(false)

  const [uncertain, setUncertain] = useState(Boolean(saved.draft))

  const [liveItem, setLiveItem] = useState(item)
  const [adjustmentType, setAdjustmentType] = useState(saved.draft?.adjustmentType ?? 'add')
  const [quantityInput, setQuantityInput] = useState(saved.draft ? String(saved.draft.quantity / item.quantityScale) : '')
  const [reason, setReason] = useState(saved.draft?.reason ?? '')
  const [step, setStep] = useState(saved.draft ? 'review' : 'edit') // 'edit' | 'review' | 'conflict'
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState(saved.error)

  const show = (amount) => formatQuantity(amount, liveItem.quantityScale, liveItem.unit)
  const parsedQty = Number(quantityInput)
  const isWholePcs = liveItem.unit !== 'pcs' || Number.isInteger(parsedQty)
  const validNumber = /^(?:\d+)(?:\.\d{1,2})?$/.test(quantityInput.trim()) && Number.isFinite(parsedQty)
    && parsedQty > 0 && isWholePcs && Number.isSafeInteger(Math.round(parsedQty * liveItem.quantityScale))
  const scaledQty = validNumber ? Math.round(parsedQty * liveItem.quantityScale) : 0

  const { available, reserved, checkedOut, unusable } = liveItem.stock
  const total = available + reserved + checkedOut + unusable

  const excessiveRemoval = adjustmentType === 'remove' && validNumber && scaledQty > available
  const validReason = reason.trim().length >= 3
  const canReview = validNumber && !excessiveRemoval && validReason && !saved.error

  const signedDelta = adjustmentType === 'add' ? scaledQty : -scaledQty
  const afterAvailable = available + signedDelta
  const afterTotal = total + signedDelta

  async function handleConfirm() {
    if (inFlight.current || saved.error || (!canReview && !uncertain)) return

    inFlight.current = true

    setSubmitting(true)
    setSubmitError('')

    try {
      intent.current ??= {
        id: liveItem.id,
        adjustmentType,
        quantity: scaledQty,
        expectedUpdatedAt: liveItem.updatedAt,
        reason: reason.trim(),
        operationId: crypto.randomUUID(),
      }

      // Persist the original key and payload before sending; retries survive closing the modal/tab.
      saveAdjustmentDraft(profile.id, intent.current)

      await inventoryClient.adjustStock(intent.current)

      clearAdjustmentDraft(profile.id, liveItem.id)

      onSuccess()
    } catch (err) {
      if (err.code === 'STOCK_CONFLICT' && err.currentStock) {
        intent.current.expectedUpdatedAt = err.currentStock.updatedAt

        try {
          saveAdjustmentDraft(profile.id, intent.current)
        } catch {
          setUncertain(true)

          setSubmitError('Unable to save recovery information. Retry this same operation before making another change.')

          return
        }

        setUncertain(false)

        setLiveItem((prev) => ({
          ...prev,
          stock: {
            available: err.currentStock.available,
            reserved: err.currentStock.reserved,
            checkedOut: err.currentStock.checkedOut,
            unusable: err.currentStock.unusable,
          },
          updatedAt: err.currentStock.updatedAt,
        }))
        setStep('conflict')
      } else {
        if (err.status >= 400 && err.status < 500 && err.code !== 'OPERATION_ID_REUSED') {
          clearAdjustmentDraft(profile.id, liveItem.id)

          intent.current = null

          setUncertain(false)
        } else {
          // Keep the original intent locked until an ambiguous response is resolved.
          setUncertain(true)
        }

        setSubmitError(err.message || 'Unable to adjust stock. Please try again.')
      }
    } finally {
      inFlight.current = false

      setSubmitting(false)
    }
  }

  return (
    <div className="ai-modal-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget && !submitting) onClose() }}>
      <div className="ai-modal" role="dialog" aria-modal="true" aria-labelledby="ai-adjust-title">
        <h2 id="ai-adjust-title">
          {step === 'conflict' ? 'Review the updated balance' : step === 'review' ? 'Confirm stock adjustment' : 'Adjust stock'}
        </h2>
        <p className="ai-modal-item">{liveItem.name}</p>
        <p className="ai-modal-meta">{liveItem.code} · {capitalize(liveItem.type)} · Unit: {liveItem.unit}</p>

        {uncertain && <p className="ai-modal-banner ai-modal-banner-warn" role="status">This change may already be saved. Retry confirmation to check the original operation; it will not adjust stock twice.</p>}

        {step === 'conflict' && (
          <div className="ai-modal-banner ai-modal-banner-warn" role="alert">
            Stock changed while you were editing. Review the current balance before confirming.
          </div>
        )}

        {excessiveRemoval && (
          <div className="ai-modal-banner ai-modal-banner-error" role="alert">
            Cannot remove {quantityInput} {liveItem.unit}. Only {show(available)} are available.
          </div>
        )}

        {submitError && (
          <div className="ai-modal-banner ai-modal-banner-error" role="alert">
            {submitError}
          </div>
        )}

        {step === 'edit' && !excessiveRemoval && (
          <div className="ai-modal-banner ai-modal-banner-info">
            Available: {show(available)} · Reserved: {show(reserved)} · Borrowed: {isReturnable(liveItem) ? show(checkedOut) : 'N/A'}
          </div>
        )}

        {(step === 'review' || step === 'conflict') && (
          <div className="ai-modal-summary">
            <p><strong>Current:</strong> {show(available)} available · {show(reserved)} reserved · {isReturnable(liveItem) ? `${show(checkedOut)} borrowed · ` : ''}{show(total)} total</p>
            {!excessiveRemoval && (
              <p className="ai-modal-preview">
                Your adjustment: {adjustmentType === 'add' ? '+' : '−'}{show(scaledQty)} → {show(afterAvailable)} available / {show(afterTotal)} total
              </p>
            )}
          </div>
        )}

        {step === 'edit' ? (
          <div className="ai-modal-fields">
            <div className="ai-modal-row">
              <label className="ai-field">
                <span>Adjustment type</span>
                <select value={adjustmentType} onChange={(e) => setAdjustmentType(e.target.value)} disabled={submitting}>
                  <option value="add">Add stock</option>
                  <option value="remove">Remove stock</option>
                </select>
              </label>
              <label className="ai-field">
                <span>Quantity</span>
                <input
                  type="number"
                  min={liveItem.unit === 'pcs' ? '1' : '0.01'}
                  step={liveItem.unit === 'pcs' ? '1' : '0.01'}
                  value={quantityInput}
                  onChange={(e) => setQuantityInput(e.target.value)}
                  disabled={submitting}
                  placeholder="0"
                />
                <small>
                  {adjustmentType === 'remove'
                    ? `Enter ${show(available)} or fewer.`
                    : liveItem.unit === 'pcs' ? 'Whole pieces only.' : `Up to 2 decimal places (${liveItem.unit}).`}
                </small>
              </label>
            </div>

            <label className="ai-field">
              <span>Reason</span>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                disabled={submitting}
                maxLength={2000}
                placeholder="e.g. Received 8 new beakers from PO-2026-018."
              />
              <small>
                {adjustmentType === 'remove'
                  ? 'Reserved and borrowed stock cannot be removed here.'
                  : 'Required for the stock audit.'}
              </small>
            </label>

            {validNumber && !excessiveRemoval && (
              <p className="ai-modal-preview">
                After saving: {show(afterAvailable)} available · {show(afterTotal)} total
              </p>
            )}
          </div>
        ) : (
          <div className="ai-modal-fields">
            <div className="ai-field">
              <span>Reason</span>
              <p className="ai-modal-reason-readonly">{reason.trim()}</p>
              <small>Your entries have been kept.</small>
            </div>
          </div>
        )}

        <div className="ai-modal-actions">
          <button className="ai-button" type="button" onClick={step === 'review' && !uncertain ? () => { intent.current = null; setStep('edit') } : onClose} disabled={submitting}>
            {uncertain ? 'Close for now' : step === 'review' ? 'Back' : 'Cancel'}
          </button>
          {step === 'edit' ? (
            <button
              className="ai-button ai-add"
              type="button"
              disabled={!canReview}
              onClick={() => { setSubmitError(''); setStep('review') }}
            >
              Review change
            </button>
          ) : (
            <button
              className="ai-button ai-add"
              type="button"
              disabled={submitting || saved.error || (excessiveRemoval && !uncertain)}
              onClick={handleConfirm}
            >
              {submitting ? 'Saving...' : step === 'conflict' ? 'Confirm updated change' : 'Confirm change'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

const UNIT_OPTIONS = {
  equipment: ['pcs'],
  disposable: ['pcs'],
  chemical: ['mL', 'L', 'mg', 'g', 'kg'],
}

const DEFAULT_RETURN_POLICY = {
  equipment: 'reusable',
  chemical: 'consumable_reconcile',
  disposable: 'no_return',
}

function hasValidPrecision(valueText, isPcs) {
  if (valueText.trim() === '') return false
  const num = Number(valueText)
  if (!Number.isFinite(num) || num < 0) return false
  if (!Number.isSafeInteger(Math.round(num * 100))) return false
  if (isPcs) return /^\d+$/.test(valueText.trim())
  return /^\d+(\.\d{1,2})?$/.test(valueText.trim())
}

function AddItemModal({ onClose, onSuccess }) {
  const [categories, setCategories] = useState([])
  const [catError, setCatError] = useState('')
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [type, setType] = useState('equipment')
  const [categoryId, setCategoryId] = useState('')
  const [unit, setUnit] = useState('pcs')
  const [returnPolicy, setReturnPolicy] = useState('reusable')
  const [location, setLocation] = useState('')
  const [specification, setSpecification] = useState('')
  const [initialStockInput, setInitialStockInput] = useState('0')
  const [thresholdInput, setThresholdInput] = useState('0')
  const [reason, setReason] = useState('Initial inventory entry')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    inventoryClient.loadCategories({ signal: controller.signal })
      .then((list) => {
        if (controller.signal.aborted) return
        setCategories(list)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setCatError(err.message)
      })
    return () => controller.abort()
  }, [])

  const matchingCategories = categories.filter((c) => c.type === type)

  // Resolve against the current type even if the catalogue arrived after a type change.
  const selectedCategoryId = matchingCategories.some((category) => category.id === categoryId)
    ? categoryId
    : matchingCategories[0]?.id ?? ''

  function handleTypeChange(nextType) {
    setType(nextType)
    setUnit(UNIT_OPTIONS[nextType][0])
    setReturnPolicy(DEFAULT_RETURN_POLICY[nextType])
    const firstMatch = categories.find((c) => c.type === nextType)
    setCategoryId(firstMatch ? firstMatch.id : '')
  }

  const normalizedCode = code.trim().toUpperCase()
  const validCode = /^[A-Z0-9][A-Z0-9-]{0,49}$/.test(normalizedCode)
  const validName = name.trim().length >= 1 && name.trim().length <= 200
  const isPcs = unit === 'pcs'
  const validInitialStock = hasValidPrecision(initialStockInput, isPcs)
  const validThreshold = hasValidPrecision(thresholdInput, isPcs)
  const canSubmit = validCode && validName && Boolean(selectedCategoryId) && validInitialStock && validThreshold && !submitting

  async function handleSubmit(e) {
    e.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    setSubmitError('')

    try {
      await inventoryClient.createItem({
        code: normalizedCode,
        name: name.trim(),
        specification: specification.trim(),
        type,
        categoryId: selectedCategoryId,
        unit,
        returnPolicy,
        location: location.trim(),
        initialStock: Math.round(Number(initialStockInput) * 100),
        lowStockThreshold: Math.round(Number(thresholdInput) * 100),
        reason: reason.trim() || 'Initial inventory entry',
      })
      onSuccess()
    } catch (err) {
      setSubmitError(err.message || 'Unable to create inventory item.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="ai-modal-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget && !submitting) onClose() }}>
      <div className="ai-modal" role="dialog" aria-modal="true" aria-labelledby="ai-add-title">
        <h2 id="ai-add-title">Add inventory item</h2>
        <p className="ai-modal-meta">Create a new catalogue entry. Image uploads are disabled.</p>

        {(submitError || catError) && (
          <div className="ai-modal-banner ai-modal-banner-error" role="alert">
            {submitError || catError}
          </div>
        )}

        <form className="ai-modal-fields" onSubmit={handleSubmit}>
          <div className="ai-modal-row">
            <label className="ai-field">
              <span>Item code</span>
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="e.g. LES-BEAKER-250ML"
                maxLength={50}
                disabled={submitting}
                required
              />
              <small>Uppercase letters, numbers, hyphens.</small>
            </label>

            <label className="ai-field">
              <span>Item name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Beaker, 250 mL"
                maxLength={200}
                disabled={submitting}
                required
              />
            </label>
          </div>

          <div className="ai-modal-row">
            <label className="ai-field">
              <span>Type</span>
              <select value={type} onChange={(e) => handleTypeChange(e.target.value)} disabled={submitting}>
                <option value="equipment">Equipment</option>
                <option value="chemical">Chemical</option>
                <option value="disposable">Disposable</option>
              </select>
            </label>

            <label className="ai-field">
              <span>Category</span>
              <select value={selectedCategoryId} onChange={(e) => setCategoryId(e.target.value)} disabled={submitting || !matchingCategories.length} required>
                {matchingCategories.length === 0 && <option value="">No categories for {type}</option>}
                {matchingCategories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="ai-modal-row">
            <label className="ai-field">
              <span>Unit</span>
              <select value={unit} onChange={(e) => setUnit(e.target.value)} disabled={submitting || type !== 'chemical'}>
                {UNIT_OPTIONS[type].map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </label>

            <label className="ai-field">
              <span>Return policy</span>
              <select value={returnPolicy} onChange={(e) => setReturnPolicy(e.target.value)} disabled={submitting}>
                <option value="reusable">Reusable</option>
                <option value="consumable_reconcile">Consumable (reconcile)</option>
                <option value="no_return">No return</option>
              </select>
            </label>
          </div>

          <div className="ai-modal-row">
            <label className="ai-field">
              <span>Initial stock ({unit})</span>
              <input
                type="number"
                min="0"
                step={isPcs ? '1' : '0.01'}
                value={initialStockInput}
                onChange={(e) => setInitialStockInput(e.target.value)}
                disabled={submitting}
                required
              />
              <small>{isPcs ? 'Whole pieces only.' : 'Up to 2 decimal places.'}</small>
            </label>

            <label className="ai-field">
              <span>Low-stock threshold ({unit})</span>
              <input
                type="number"
                min="0"
                step={isPcs ? '1' : '0.01'}
                value={thresholdInput}
                onChange={(e) => setThresholdInput(e.target.value)}
                disabled={submitting}
                required
              />
            </label>
          </div>

          <div className="ai-modal-row">
            <label className="ai-field">
              <span>Location</span>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="e.g. Cabinet A-3"
                maxLength={200}
                disabled={submitting}
              />
            </label>

            <label className="ai-field">
              <span>Specification</span>
              <input
                type="text"
                value={specification}
                onChange={(e) => setSpecification(e.target.value)}
                placeholder="Optional details"
                maxLength={1000}
                disabled={submitting}
              />
            </label>
          </div>

          {Number(initialStockInput) > 0 && (
            <label className="ai-field">
              <span>Initial stock reason</span>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={2000}
                disabled={submitting}
              />
            </label>
          )}

          <div className="ai-modal-actions">
            <button className="ai-button" type="button" onClick={onClose} disabled={submitting}>Cancel</button>
            <button className="ai-button ai-add" type="submit" disabled={!canSubmit}>
              {submitting ? 'Saving...' : 'Create item'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function EditDetailsModal({ item, onClose, onSuccess }) {
  const { profile } = useAuth()

  const [saved] = useState(() => {
    try { return { draft: readEditDraft(profile.id, item.id), error: '' } }
    catch { return { draft: null, error: 'Saved edit recovery is unavailable. Review the item outcome before clearing recovery.' } }
  })

  const controller = useRef(null)

  useEffect(() => () => controller.current?.abort(), [])
  const inFlight = useRef(false)

  // Created on the first save and kept until the outcome is known, so a lost response can be retried safely.
  const intent = useRef(saved.draft)

  const [liveItem, setLiveItem] = useState(item)
  const [name, setName] = useState(saved.draft?.name ?? item.name)
  const [specification, setSpecification] = useState(saved.draft?.specification ?? item.specification ?? '')
  const [location, setLocation] = useState(saved.draft?.location ?? item.location ?? '')
  const [tagsInput, setTagsInput] = useState((saved.draft?.tags ?? item.tags ?? []).join(', '))
  const [thresholdInput, setThresholdInput] = useState(String((saved.draft?.lowStockThreshold ?? item.lowStockThreshold) / item.quantityScale))
  const [reason, setReason] = useState(saved.draft?.reason ?? '')
  const [conflict, setConflict] = useState(false)
  const [uncertain, setUncertain] = useState(Boolean(saved.draft))
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')

  const isPcs = liveItem.unit === 'pcs'
  const show = (amount) => formatQuantity(amount, liveItem.quantityScale, liveItem.unit)

  const validName = name.trim().length >= 1 && name.trim().length <= 200
  const validThreshold = hasValidPrecision(thresholdInput, isPcs)
  const scaledThreshold = validThreshold ? Math.round(Number(thresholdInput) * liveItem.quantityScale) : null
  const tags = tagsInput.split(',').map((tag) => tag.trim()).filter(Boolean)
  const validTags = tags.length <= 20

  const changes = {}

  if (name.trim() !== liveItem.name) changes.name = name.trim()
  if (specification.trim() !== (liveItem.specification ?? '')) changes.specification = specification.trim()
  if (location.trim() !== (liveItem.location ?? '')) changes.location = location.trim()
  if (scaledThreshold !== null && scaledThreshold !== liveItem.lowStockThreshold) changes.lowStockThreshold = scaledThreshold
  if (JSON.stringify(tags) !== JSON.stringify(liveItem.tags ?? [])) changes.tags = tags

  const hasChanges = Object.keys(changes).length > 0
  const canSave = validName && validThreshold && validTags
    && (hasChanges || uncertain) && !submitting && !saved.error

  async function handleSave() {
    if (inFlight.current || !canSave) return

    inFlight.current = true

    setSubmitting(true)
    setSubmitError('')

    try {
      intent.current ??= {
        id: liveItem.id,
        operationId: crypto.randomUUID(),
        expectedUpdatedAt: liveItem.updatedAt,
        ...changes,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      }

      try {
        saveEditDraft(profile.id, intent.current)
      } catch {
        setUncertain(true)

        setSubmitError('Edit was not sent: allow browser storage to save its recovery copy, then retry.')

        return
      }

      controller.current = new AbortController()

      await inventoryClient.updateItem({ ...intent.current, signal: controller.current.signal })

      if (controller.current.signal.aborted) return

      try { clearEditDraft(profile.id, item.id) }
      catch {
        setUncertain(true)

        setSubmitError('Edit confirmed, but recovery could not be cleared. Checking the same operation again is safe.')

        return
      }

      onSuccess()
    } catch (err) {
      if (controller.current?.signal.aborted) return

      const definitive = err.code === 'ITEM_CONFLICT' && err.currentItem
        || [400, 404].includes(err.status) && ['INVALID_EDIT', 'NO_CHANGES', 'WHOLE_PIECES_ONLY', 'RATION_NOTE_REQUIRED', 'ITEM_NOT_FOUND', 'FIELD_NOT_EDITABLE'].includes(err.code)

      if (definitive) {
        try { clearEditDraft(profile.id, item.id) }
        catch {
          setUncertain(true)

          setSubmitError('The edit was rejected, but recovery could not be cleared. Allow storage and retry this check.')

          return
        }
      }

      if (err.code === 'ITEM_CONFLICT' && err.currentItem) {
        // The server rejected this attempt before saving, so the next one can safely use a new key.
        intent.current = null

        setUncertain(false)
        setConflict(true)
        setLiveItem((prev) => ({
          ...prev,
          name: err.currentItem.name,
          specification: err.currentItem.specification,
          location: err.currentItem.location,
          lowStockThreshold: err.currentItem.lowStockThreshold,
          tags: err.currentItem.tags ?? [],
          updatedAt: err.currentItem.updatedAt,
        }))
      } else if ([400, 404].includes(err.status) && ['INVALID_EDIT', 'NO_CHANGES', 'WHOLE_PIECES_ONLY', 'RATION_NOTE_REQUIRED', 'ITEM_NOT_FOUND', 'FIELD_NOT_EDITABLE'].includes(err.code)) {
        intent.current = null

        setUncertain(false)
        setSubmitError(err.message || 'Unable to save the item details.')
      } else {
        // Keep the original intent locked until an ambiguous response is resolved.
        setUncertain(true)
        setSubmitError(err.message || 'Unable to confirm the edit. Retry this same change safely.')
      }
    } finally {
      inFlight.current = false

      setSubmitting(false)
    }
  }

  const locked = submitting || uncertain

  return (
    <div className="ai-modal-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget && !submitting) onClose() }}>
      <div className="ai-modal" role="dialog" aria-modal="true" aria-labelledby="ai-edit-title">
        <h2 id="ai-edit-title">{conflict ? 'Review the updated details' : 'Edit item details'}</h2>
        <p className="ai-modal-item">{liveItem.code}</p>
        <p className="ai-modal-meta">{capitalize(liveItem.type)} · Unit: {liveItem.unit} · Stock quantities are changed with Adjust stock.</p>

        {uncertain && <p className="ai-modal-banner ai-modal-banner-warn" role="status">This edit may already be saved. Retry confirmation to check the original operation; it will not edit the item twice.</p>}

        {conflict && (
          <div className="ai-modal-banner ai-modal-banner-warn" role="alert">
            This item changed while you were editing. Your entries are kept; review them against the current details before confirming.
          </div>
        )}

        {submitError && <div className="ai-modal-banner ai-modal-banner-error" role="alert">{submitError}</div>}

        {conflict && (
          <div className="ai-modal-compare">
            <p><strong>Current name:</strong> {liveItem.name}</p>
            <p><strong>Current location:</strong> {liveItem.location || '—'}</p>
            <p><strong>Current specification:</strong> {liveItem.specification || '—'}</p>
            <p><strong>Current low-stock threshold:</strong> {show(liveItem.lowStockThreshold)}</p>
          </div>
        )}

        <div className="ai-modal-fields">
          <label className="ai-field">
            <span>Item name</span>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} disabled={locked} />
          </label>

          <div className="ai-modal-row">
            <label className="ai-field">
              <span>Location</span>
              <input type="text" value={location} onChange={(e) => setLocation(e.target.value)} maxLength={200} disabled={locked} />
            </label>

            <label className="ai-field">
              <span>Low-stock threshold ({liveItem.unit})</span>
              <input
                type="number"
                min="0"
                step={isPcs ? '1' : '0.01'}
                value={thresholdInput}
                onChange={(e) => setThresholdInput(e.target.value)}
                disabled={locked}
              />
              <small>{isPcs ? 'Whole pieces only.' : 'Up to 2 decimal places.'}</small>
            </label>
          </div>

          <label className="ai-field">
            <span>Specification</span>
            <input type="text" value={specification} onChange={(e) => setSpecification(e.target.value)} maxLength={1000} disabled={locked} />
          </label>

          <label className="ai-field">
            <span>Tags</span>
            <input
              type="text"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              maxLength={2000}
              disabled={locked}
              aria-invalid={!validTags}
              aria-describedby={!validTags ? 'ai-edit-tags-error' : undefined}
              placeholder="Separate tags with commas"
            />
            <small>Enter up to 20 tags, separated by commas.</small>
            {!validTags && <small className="ai-modal-banner-error" id="ai-edit-tags-error" role="alert">Use no more than 20 tags.</small>}
          </label>

          <label className="ai-field">
            <span>Reason (optional)</span>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={2000}
              disabled={locked}
              placeholder="e.g. Corrected the label after a stock check."
            />
            <small>Saved with who changed what and when.</small>
          </label>
        </div>

        {(uncertain || saved.error) && <button className="ai-button" type="button" disabled={submitting} onClick={() => {
          if (!window.confirm('Discard this recovery copy? This does not undo an edit. Check the saved item before making a new change.')) return

          try { clearEditDraft(profile.id, item.id); onClose() }
          catch { setSubmitError('Unable to clear recovery. Allow browser storage and retry.') }
        }}>Discard saved check</button>}

        <div className="ai-modal-actions">
          <button className="ai-button" type="button" onClick={onClose} disabled={submitting}>
            {uncertain ? 'Close for now' : 'Cancel'}
          </button>
          <button className="ai-button ai-add" type="button" disabled={!canSave} onClick={handleSave}>
            {submitting ? 'Saving...' : uncertain ? 'Retry confirmation' : conflict ? 'Confirm updated change' : 'Save changes'}
          </button>
        </div>
      </div>
    </div>
  )
}

function InventoryLifecycleModal({ item, operation, onClose, onSuccess, onRejected }) {
  const { profile } = useAuth()
  const isRationing = operation === 'rationing'
  const [saved] = useState(() => {
    try {
      return { draft: readInventoryLifecycleDraft(profile.id, item.id, operation), error: '' }
    } catch {
      return { draft: null, error: 'Saved recovery could not be read. Reconcile this operation before discarding it.' }
    }
  })
  const intent = useRef(saved.draft)
  const inFlight = useRef(false)
  const isPcs = item.unit === 'pcs'
  const [isRationed, setIsRationed] = useState(saved.draft?.isRationed ?? item.rationed)
  const [rationLimitInput, setRationLimitInput] = useState(
    saved.draft?.rationLimit != null ? String(saved.draft.rationLimit / item.quantityScale)
      : item.rationLimit != null ? String(item.rationLimit / item.quantityScale) : '',
  )
  const [rationNote, setRationNote] = useState(saved.draft?.rationNote ?? item.rationExplanation ?? '')
  const isActive = saved.draft?.isActive ?? !item.isActive
  const [reason, setReason] = useState(saved.draft?.reason ?? '')
  const [uncertain, setUncertain] = useState(Boolean(saved.draft))
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const show = (quantity) => formatQuantity(quantity, item.quantityScale, item.unit)
  const validLimit = rationLimitInput.trim() === '' || hasValidPrecision(rationLimitInput, isPcs)
  const scaledLimit = isRationed && rationLimitInput.trim() && validLimit
    ? Math.round(Number(rationLimitInput) * item.quantityScale) : null
  const cleanNote = isRationed ? rationNote.trim() : ''
  const reasonValid = reason.trim().length > 0 && reason.trim().length <= 2000
  const rationingValid = !isRationed || (validLimit && cleanNote.length >= 1 && cleanNote.length <= 1000)
  const policyChanged = isRationed !== item.rationed || scaledLimit !== (item.rationLimit ?? null)
    || cleanNote !== (item.rationExplanation ?? '')
  const canConfirm = !saved.error && !submitting && (uncertain
    || (reasonValid && (isRationing ? rationingValid && policyChanged : isActive !== item.isActive)))
  const locked = submitting || uncertain || Boolean(saved.error)

  async function handleConfirm() {
    if (inFlight.current || !canConfirm) return

    inFlight.current = true
    setSubmitting(true)
    setSubmitError('')

    try {
      intent.current ??= {
        itemId: item.id,
        operationId: crypto.randomUUID(),
        expectedUpdatedAt: item.updatedAt,
        reason: reason.trim(),
        ...(isRationing
          ? { isRationed, rationLimit: scaledLimit, rationNote: cleanNote }
          : { isActive }),
      }

      try {
        saveInventoryLifecycleDraft(profile.id, item.id, operation, intent.current)
      } catch {
        setUncertain(true)
        setSubmitError('Not sent: allow browser storage to save this operation, then retry the same confirmation.')
        return
      }

      setUncertain(true)
      const mutation = isRationing ? inventoryClient.setRationing : inventoryClient.setActive
      await mutation({ id: item.id, ...intent.current })

      try {
        clearInventoryLifecycleDraft(profile.id, item.id, operation)
      } catch {
        setSubmitError('Saved, but its recovery copy could not be cleared. Retry to confirm the same operation.')
        return
      }

      onSuccess(isRationing ? 'Rationing policy saved.' : (isActive ? 'Item reactivated.' : 'Item retired.'))
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && error.code !== 'LIFECYCLE_OPERATION_CONFLICT') {
        try {
          clearInventoryLifecycleDraft(profile.id, item.id, operation)
        } catch {
          setSubmitError('The operation was rejected, but its recovery copy could not be cleared. Retry this check.')
          return
        }

        intent.current = null
        setUncertain(false)
        onRejected(error)
      } else {
        setUncertain(true)
        setSubmitError(error.message || 'Unable to confirm the result. Retry the same operation safely.')
      }
    } finally {
      inFlight.current = false
      setSubmitting(false)
    }
  }

  function discardRecovery() {
    if (!window.confirm('Discard this recovery copy? This does not undo a saved operation. Check inventory and history first.')) return

    try {
      clearInventoryLifecycleDraft(profile.id, item.id, operation)
      onClose()
    } catch {
      setSubmitError('Unable to clear recovery. Allow browser storage and retry.')
    }
  }

  const oldPolicy = `${item.rationed ? 'Rationed' : 'Not rationed'} · ${
    item.rationed && item.rationLimit != null ? `${show(item.rationLimit)} cap` : 'no cap'
  }`
  const nextPolicy = `${isRationed ? 'Rationed' : 'Not rationed'} · ${
    isRationed && scaledLimit != null ? `${show(scaledLimit)} cap` : 'no cap'
  }`
  const actionLabel = isRationing ? 'Save rationing policy' : (isActive ? 'Reactivate item' : 'Retire item')

  return (
    <div className="ai-modal-backdrop" role="presentation" onClick={(event) => {
      if (event.target === event.currentTarget && !submitting) onClose()
    }}>
      <div className="ai-modal" role="dialog" aria-modal="true"
        aria-labelledby={`ai-${operation}-title`}>
        <h2 id={`ai-${operation}-title`}>{isRationing ? 'Rationing policy' : (isActive ? 'Reactivate item' : 'Retire item')}</h2>
        <p className="ai-modal-item">{item.code} · {item.name}</p>
        <p className="ai-modal-meta">{capitalize(item.type)} · Unit: {item.unit}</p>
        {uncertain && <p className="ai-modal-banner ai-modal-banner-warn" role="status">
          This operation may already be saved. Retry with the original key, version and payload.
        </p>}
        {saved.error && <p className="ai-modal-banner ai-modal-banner-error" role="alert">{saved.error}</p>}
        {submitError && <p className="ai-modal-banner ai-modal-banner-error" role="alert">{submitError}</p>}

        {isRationing ? (
          <>
            <div className="ai-modal-summary">
              <p><strong>Current:</strong> {oldPolicy}</p>
              <p><strong>Preview:</strong> {nextPolicy}</p>
              {isRationed && rationNote.trim() && <p><strong>Student explanation:</strong> {rationNote.trim()}</p>}
            </div>
            <div className="ai-modal-fields">
              <label className="ai-checkbox">
                <input type="checkbox" checked={isRationed}
                  onChange={(event) => setIsRationed(event.target.checked)} disabled={locked} />
                Enable rationed quantity policy
              </label>
              <label className="ai-field">
                <span>Optional per-request cap ({item.unit})</span>
                <input type="number" min={isPcs ? '1' : '0.01'} step={isPcs ? '1' : '0.01'}
                  value={rationLimitInput} onChange={(event) => setRationLimitInput(event.target.value)}
                  disabled={locked || !isRationed} aria-invalid={isRationed && !validLimit} />
                <small>{isPcs ? 'Use whole pieces.' : 'Use up to two decimal places.'} Leave blank for no numeric cap.</small>
              </label>
              <label className="ai-field">
                <span>Student-visible explanation</span>
                <input type="text" value={rationNote}
                  onChange={(event) => setRationNote(event.target.value)} maxLength={1000}
                  disabled={locked || !isRationed} placeholder="Why the quantity is limited" />
                {isRationed && !rationingValid && <small className="ai-modal-banner-error" role="alert">
                  Enter a valid cap and explanation.
                </small>}
              </label>
            </div>
          </>
        ) : (
          <>
            <div className="ai-modal-summary">
              <p><strong>Current state:</strong> {item.isActive ? 'Active' : 'Retired'}</p>
              <p><strong>After confirmation:</strong> {isActive ? 'Active and eligible for new selection' : 'Retired; blocked from new selection'}</p>
              <p>{isActive
                ? 'Reactivation does not restore damaged stock or change any quantity.'
                : 'Existing bookings, loans, returns and history remain; no stock or approved allocation is changed.'}</p>
            </div>
          </>
        )}

        {!saved.draft && !saved.error && (
          <label className="ai-field">
            <span>Reason</span>
            <input type="text" value={reason} onChange={(event) => setReason(event.target.value)}
              maxLength={2000} disabled={locked} placeholder="Why this policy or catalogue state is changing" />
            {!reasonValid && <small>Enter a reason before saving.</small>}
          </label>
        )}
        {saved.draft && <p className="ai-modal-reason-readonly">Reason: {saved.draft.reason}</p>}

        {(uncertain || saved.error) && <button className="ai-button" type="button" disabled={submitting}
          onClick={discardRecovery}>Discard saved check</button>}
        <div className="ai-modal-actions">
          <button className="ai-button" type="button" onClick={onClose} disabled={submitting}>
            {uncertain ? 'Close for now' : 'Cancel'}
          </button>
          <button className="ai-button ai-add" type="button" disabled={!canConfirm} onClick={handleConfirm}>
            {submitting ? 'Saving...' : uncertain ? 'Retry same operation' : actionLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

function InventoryWorkspace() {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [truncated, setTruncated] = useState(false)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [adjustItem, setAdjustItem] = useState(null)
  const [editItem, setEditItem] = useState(null)
  const [lifecycleAction, setLifecycleAction] = useState(null)
  const [auditState, setAuditState] = useState({
    itemId: null, version: -1, entries: [], total: 0, loading: false, error: '',
  })
  const [statusMessage, setStatusMessage] = useState('')
  const [showAddModal, setShowAddModal] = useState(false)
  const [query, setQuery] = useState('')
  const [type, setType] = useState('All')
  const [status, setStatus] = useState('All')
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState(null)
  const detailRef = useRef(null)

  useEffect(() => {
    const controller = new AbortController()

    inventoryClient.load({ signal: controller.signal })
      .then(({ items: rows, truncated: partial }) => {
        if (controller.signal.aborted) return

        setItems(rows)
        setTruncated(partial)
        setError('')
        setLoading(false)
        setSelectedId((current) => (rows.some((row) => row.id === current) ? current : null))
      })
      .catch((loadError) => {
        if (controller.signal.aborted) return

        setItems([])
        setTruncated(false)
        setError(loadError.message)
        setLoading(false)
      })

    return () => controller.abort()
  }, [refreshVersion])

  useEffect(() => {
    if (selectedId) detailRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }, [selectedId])

  useEffect(() => {
    if (!selectedId) return undefined

    const controller = new AbortController()

    inventoryClient.loadAudit(selectedId, { signal: controller.signal })
      .then(({ entries, total }) => {
        if (!controller.signal.aborted) {
          setAuditState({ itemId: selectedId, version: refreshVersion, entries, total, loading: false, error: '' })
        }
      })
      .catch((auditError) => {
        if (!controller.signal.aborted) {
          setAuditState({
            itemId: selectedId, version: refreshVersion, entries: [], total: 0, loading: false, error: auditError.message,
          })
        }
      })

    return () => controller.abort()
  }, [selectedId, refreshVersion])

  function retry() {
    setLoading(true)
    setError('')
    setRefreshVersion((version) => version + 1)
  }

  function changeFilter(setter) {
    return (value) => {
      setter(value)
      setPage(1)
    }
  }

  const types = useMemo(() => [...new Set(items.map((item) => item.type))].sort(), [items])
  const filtered = useMemo(
    () => filterAdminItems(items, { query, type, status }),
    [items, query, type, status],
  )
  const paged = paginate(filtered, page, PAGE_SIZE)
  const viewState = getInventoryState({ loading, error, items })
  const selectedItem = items.find((item) => item.id === selectedId) ?? null
  const selectedAuditState = auditState.itemId === selectedId && auditState.version === refreshVersion
    ? auditState : { entries: [], total: 0, loading: Boolean(selectedId), error: '' }
  const ready = viewState === 'ready'

  return (
    <main className="ai-page" id="staff-inventory">
      <section className="ai-title-row">
        <h1>Manage inventory</h1>
        <p>Review stock balances and make authorized adjustments with a recorded reason.</p>
      </section>

      <section aria-label="Inventory filters" className="ai-toolbar">
        <label className="ai-field ai-search">
          <span>Find an item</span>
          <input
            onChange={(event) => changeFilter(setQuery)(event.target.value)}
            placeholder="Search item name or code"
            type="search"
            value={query}
          />
        </label>
        <label className="ai-field">
          <span>Item type</span>
          <select onChange={(event) => changeFilter(setType)(event.target.value)} value={type}>
            <option value="All">All types</option>
            {types.map((value) => <option key={value} value={value}>{capitalize(value)}</option>)}
          </select>
        </label>
        <label className="ai-field">
          <span>Availability</span>
          <select onChange={(event) => changeFilter(setStatus)(event.target.value)} value={status}>
            <option value="All">All</option>
            {itemStatuses.map((value) => <option key={value} value={value}>{statusLabels[value]}</option>)}
          </select>
        </label>
        <button
          className="ai-button ai-add"
          onClick={() => setShowAddModal(true)}
          type="button"
        >
          Add inventory item
        </button>
      </section>

      {statusMessage && <p className="ai-notice" role="status">{statusMessage}</p>}

      {truncated && ready && (
        <p className="ai-notice" role="status">
          Only the first {items.length} items were loaded, so search and filters may be incomplete.
        </p>
      )}

      <section aria-label="Inventory list" className="ai-list-panel">
        <h2 className="ai-list-title">Equipment, chemicals and supplies</h2>

        <div className="ai-table-scroll">
          <table className="ai-table">
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Type</th>
                <th className="ai-num" scope="col">Available</th>
                <th className="ai-num" scope="col">Reserved</th>
                <th className="ai-num" scope="col">Borrowed</th>
                <th className="ai-num" scope="col">Damaged</th>
                <th scope="col">Availability</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {viewState === 'loading' && (
                <tr><td className="ai-message" colSpan="8" role="status">Loading inventory...</td></tr>
              )}
              {viewState === 'error' && (
                <tr>
                  <td className="ai-message ai-message-error" colSpan="8" role="alert">
                    <p>{error}</p>
                    <button className="ai-button" onClick={retry} type="button">Try again</button>
                  </td>
                </tr>
              )}
              {viewState === 'empty' && (
                <tr><td className="ai-message" colSpan="8">No inventory items have been added yet.</td></tr>
              )}
              {ready && filtered.length === 0 && (
                <tr><td className="ai-message" colSpan="8">No items match these filters.</td></tr>
              )}
              {ready && paged.items.map((item) => {
                const show = (amount) => formatQuantity(amount, item.quantityScale, item.unit)

                return (
                  <tr className={item.id === selectedId ? 'ai-selected' : ''} key={item.id}>
                    <td>
                      <button
                        aria-current={item.id === selectedId ? 'true' : undefined}
                        className="ai-item-button"
                        onClick={() => setSelectedId(item.id)}
                        type="button"
                      >
                        <span className="ai-item-name">{item.name}</span>
                        <span className="ai-item-meta">{item.code}</span>
                      </button>
                    </td>
                    <td>{capitalize(item.type)}</td>
                    <td className="ai-num">{show(item.stock.available)}</td>
                    <td className="ai-num">{show(item.stock.reserved)}</td>
                    <td className="ai-num">{isReturnable(item) ? show(item.stock.checkedOut) : 'Not returnable'}</td>
                    <td className={`ai-num ${item.stock.unusable > 0 ? 'ai-damaged' : ''}`}>
                      {show(item.stock.unusable)}
                    </td>
                    <td><StatusPill status={getItemStatus(item)} /></td>
                    <td>
                      {rowAction(item) === 'adjust' ? (
                        <button
                          className="ai-action"
                          onClick={() => setAdjustItem(item)}
                          type="button"
                        >
                          Adjust stock
                        </button>
                      ) : (
                        <button className="ai-action" onClick={() => setSelectedId(item.id)} type="button">
                          View item
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        <footer className="ai-footer">
          <span>
            Showing <strong>{ready ? paged.rangeStart : 0}–{ready ? paged.rangeEnd : 0}</strong> of{' '}
            <strong>{ready ? paged.total : 0}</strong> items
          </span>
          <nav aria-label="Inventory pagination" className="ai-pagination">
            <button disabled={!ready || paged.page === 1} onClick={() => setPage(paged.page - 1)} type="button">
              Previous
            </button>
            {pageNumbers(paged.page, paged.totalPages).map((number, index) =>
              number === '…' ? (
                <span aria-hidden="true" key={`gap-${index}`}>…</span>
              ) : (
                <button
                  aria-current={number === paged.page ? 'page' : undefined}
                  className={number === paged.page ? 'ai-page-active' : ''}
                  disabled={!ready}
                  key={number}
                  onClick={() => setPage(number)}
                  type="button"
                >
                  {number}
                </button>
              ),
            )}
            <button
              disabled={!ready || paged.page === paged.totalPages}
              onClick={() => setPage(paged.page + 1)}
              type="button"
            >
              Next
            </button>
          </nav>
        </footer>
        <p className="ai-footnote">
          Stock adjustments require a reason. Reserved and borrowed stock cannot be silently removed.
        </p>
      </section>

      <div ref={detailRef}>
        {selectedItem && (
          <ItemDetail
            item={selectedItem}
            audit={selectedAuditState.entries}
            auditState={selectedAuditState}
            onClose={() => setSelectedId(null)}
            onEdit={() => setEditItem(selectedItem)}
            onRationing={() => setLifecycleAction({ item: selectedItem, operation: 'rationing' })}
            onCatalogueState={() => setLifecycleAction({ item: selectedItem, operation: 'active' })}
            onRefreshAudit={() => setRefreshVersion((version) => version + 1)}
          />
        )}
      </div>

      {adjustItem && (
        <AdjustStockModal
          item={adjustItem}
          onClose={() => setAdjustItem(null)}
          onSuccess={() => {
            setAdjustItem(null)
            setRefreshVersion((version) => version + 1)
          }}
        />
      )}

      {editItem && (
        <EditDetailsModal
          item={editItem}
          onClose={() => setEditItem(null)}
          onSuccess={() => {
            setEditItem(null)
            setRefreshVersion((version) => version + 1)
          }}
        />
      )}

      {lifecycleAction && (
        <InventoryLifecycleModal
          item={lifecycleAction.item}
          operation={lifecycleAction.operation}
          onClose={() => setLifecycleAction(null)}
          onSuccess={(message) => {
            setLifecycleAction(null)
            setStatusMessage(`${message} Inventory and audit history refreshed.`)
            setRefreshVersion((version) => version + 1)
          }}
          onRejected={(rejection) => {
            setLifecycleAction(null)
            setStatusMessage(`No change was saved: ${rejection.message} Inventory and audit history refreshed.`)
            setRefreshVersion((version) => version + 1)
          }}
        />
      )}

      {showAddModal && (
        <AddItemModal
          onClose={() => setShowAddModal(false)}
          onSuccess={() => {
            setShowAddModal(false)
            setRefreshVersion((version) => version + 1)
          }}
        />
      )}
    </main>
  )
}

export default function AdminInventoryPage() {
  const { profile } = useAuth()

  return <InventoryWorkspace key={profile.id} />
}
