import RationingNote from '../components/RationingNote.jsx'

import { useEffect, useRef, useState } from 'react'

import { Link, useSearchParams } from 'react-router'

import { useAuth } from '../auth/AuthContext.js'

import { getIdToken } from '../auth/getIdToken.js'

import { bookingStatuses, createAdminBookingClient } from '../services/adminBookings.js'

import { clearPickupAttempt, createPickupIntent, readPickupAttempts, savePickupAttempt } from '../services/pickupDraft.js'

import { formatStudentDate } from '../services/studentRequests.js'
import { manilaToday } from '../student/booking/booking.js'

import './admin.css'

const statusFilters = Object.values(bookingStatuses).filter((status) => status !== 'Pending')

const statusKeyByLabel = Object.fromEntries(
  Object.entries(bookingStatuses).map(([key, label]) => [label, key]),
)

const sortOptions = [
  { value: 'created_at', label: 'Submitted date', ascLabel: 'Oldest first', descLabel: 'Newest first' },
  { value: 'borrow_date', label: 'Pickup date', ascLabel: 'Earliest first', descLabel: 'Latest first' },
  { value: 'return_date', label: 'Expected return date', ascLabel: 'Earliest first', descLabel: 'Latest first' },
]

const PAGE_LIMIT = 20

const bookingClient = createAdminBookingClient({ getAccessToken: getIdToken })

const cancellationReasonRequired = 'Enter a reason before cancelling this booking.'

function loadPickupAttempts(profileId) {
  try {
    return { attempts: readPickupAttempts(profileId), error: '' }
  } catch {
    return { attempts: [], error: 'This browser could not read saved pickups. Allow browser storage, then retry the saved checks before confirming another pickup.' }
  }
}

function BookingStatus({ status }) {
  const className = status.toLowerCase().replaceAll(' ', '-')
  return <span className={`booking-status ${className}`}>{status}</span>
}

function AdminDashboard() {
  const { profile, signOut } = useAuth()

  const [searchParams] = useSearchParams()

  const requestId = searchParams.get('request')

  const linkedRequestId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId ?? '') ? requestId : null

  return <BookingReview key={`${profile.id}:${linkedRequestId ?? 'queue'}`} linkedRequestId={linkedRequestId} profileId={profile.id} onSignIn={signOut} />
}

function BookingReview({ linkedRequestId, profileId, onSignIn }) {
  const [listResult, setListResult] = useState(null)

  const [detailResult, setDetailResult] = useState(null)

  const [page, setPage] = useState(1)

  const [selectedId, setSelectedId] = useState(linkedRequestId)

  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('All')
  const [sortBy, setSortBy] = useState('created_at')
  const [sortDir, setSortDir] = useState('desc')
  const [notice, setNotice] = useState('')

  const [cancellationDraft, setCancellationDraft] = useState(null)
  const [pickupDraft, setPickupDraft] = useState(null)

  const [pickupRecovery, setPickupRecovery] = useState(() => loadPickupAttempts(profileId))

  const [pickupFailureCode, setPickupFailureCode] = useState('')

  const pickupInFlight = useRef(false)

  const pickupController = useRef(null)

  const cancellationNotice = useRef(null)

  const [saving, setSaving] = useState(false)

  const [needsRefresh, setNeedsRefresh] = useState(false)

  const [refreshVersion, setRefreshVersion] = useState(0)

  const statusParam = filter === 'All' ? 'all' : (statusKeyByLabel[filter] || 'all')

  const listKey = JSON.stringify([page, statusParam, query, sortBy, sortDir, refreshVersion])

  const currentList = listResult?.key === listKey ? listResult : null

  const bookings = currentList?.bookings ?? []

  const total = currentList?.total ?? 0

  const loading = currentList === null

  const loadError = currentList?.error ?? ''

  const selectedRow = bookings.find((booking) => booking.id === selectedId)

  const detailId = selectedRow?.id ?? (selectedId === linkedRequestId ? linkedRequestId : null)

  // List responses cannot overwrite edits. Refetch details only when their saved version changes or staff refresh.
  const detailKey = detailId ? JSON.stringify([detailId, selectedRow?.updatedAt ?? null, refreshVersion]) : null

  const currentDetail = detailKey && detailResult?.key === detailKey ? detailResult : null

  const detailLoading = Boolean(detailId && !currentDetail)

  const detailError = currentDetail?.error ?? ''

  const selectedBooking = currentDetail?.booking ?? selectedRow

  const selectedPickup = pickupRecovery.attempts.find((saved) => saved.intent?.requestId === selectedBooking?.id)?.intent

  const pickupBlocked = Boolean(pickupRecovery.error || selectedPickup || pickupRecovery.attempts.some((saved) => !saved.intent))

  const decisionBlocked = saving || loading || detailLoading || Boolean(detailError) || needsRefresh || !currentDetail?.booking || pickupBlocked

  const canCancel = ['Approved', 'Ready for pickup'].includes(selectedBooking?.status)
  const pickupDraftActive = Boolean(selectedBooking && pickupDraft?.id === selectedBooking.id)
  const pickupQuantities = selectedPickup
    ? Object.fromEntries(selectedPickup.items.map((item) => [item.requestItemId, item.quantity / 100]))
    : pickupDraftActive ? pickupDraft.quantities : {}
  const pickupReduced = selectedBooking?.status === 'Ready for pickup' && selectedBooking.items.some((item) =>
    (pickupQuantities[item.id] ?? item.allocated) < item.allocated)
  const canExpire = canCancel && manilaToday() > selectedBooking.pickupAt
  const cancellationReason = cancellationDraft && cancellationDraft.id === selectedBooking?.id ? cancellationDraft.reason : ''
  const cancellation = currentDetail?.booking?.cancellation
  const reasonInvalid = notice?.field === 'cancellation-reason'

  useEffect(() => {
    if (notice?.role) cancellationNotice.current?.focus()
  }, [notice])

  useEffect(() => {
    function changedStorage(event) {
      if (event.key === null || event.key.startsWith(`les-pickup-attempt:${encodeURIComponent(profileId)}:`)) {
        setPickupRecovery(loadPickupAttempts(profileId))
      }
    }

    window.addEventListener('storage', changedStorage)

    return () => {
      window.removeEventListener('storage', changedStorage)
      pickupController.current?.abort()
    }
  }, [profileId])

  useEffect(() => {
    const controller = new AbortController()

    bookingClient.load({
      page,
      limit: PAGE_LIMIT,
      status: statusParam,
      search: query,
      sortBy,
      sortDir,
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return

        const lastPage = Math.max(1, Math.ceil(result.total / PAGE_LIMIT))

        if (page > lastPage) {
          setPage(lastPage)

          return
        }

        setListResult({ ...result, key: listKey, error: '' })

        setSelectedId((current) =>
          (current && current === linkedRequestId) || result.bookings.some((row) => row.id === current) ? current : (result.bookings[0]?.id ?? null),
        )
      })
      .catch((error) => {
        if (controller.signal.aborted) return

        setListResult({ key: listKey, bookings: [], total: 0, error: error.message })
      })

    return () => controller.abort()
  }, [page, statusParam, query, sortBy, sortDir, listKey, linkedRequestId])

  useEffect(() => {
    if (!detailKey || detailResult?.key === detailKey) {
      return
    }

    const controller = new AbortController()

    bookingClient.loadDetail(detailId, { signal: controller.signal })
      .then((detail) => {
        if (controller.signal.aborted) return

        setDetailResult({ key: detailKey, booking: detail, error: '' })

        if (detail.status === 'Ready for pickup') {
          setPickupDraft((draft) => draft?.id === detail.id ? draft : {
            id: detail.id,
            quantities: Object.fromEntries(detail.items.map((item) => [item.id, item.allocated])),
            notes: '',
          })
        } else {
          setPickupDraft((draft) => draft?.id === detail.id ? null : draft)
        }

        setNeedsRefresh(false)
      })
      .catch((error) => {
        if (controller.signal.aborted) return

        setDetailResult({ key: detailKey, booking: null, error: error.message })
      })

    return () => controller.abort()
  }, [detailId, detailKey, detailResult?.key])

  function refreshBookings() {
    setRefreshVersion((version) => version + 1)
  }

  function updateFilter(nextFilter) {
    setFilter(nextFilter)
    setPage(1)
  }

  function updateQuery(nextQuery) {
    setQuery(nextQuery)
    setPage(1)
  }

  function updateSort(nextSortBy, nextSortDir = sortDir) {
    setSortBy(nextSortBy)
    setSortDir(nextSortDir)
    setPage(1)
  }

  const visibleBookings = bookings
  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT))
  const activeSortOption = sortOptions.find((option) => option.value === sortBy) || sortOptions[0]
  const rangeStart = total === 0 ? 0 : (page - 1) * PAGE_LIMIT + 1
  const rangeEnd = Math.min(total, (page - 1) * PAGE_LIMIT + visibleBookings.length)

  function updateSelectedBooking(updater) {
    setDetailResult((current) => {
      if (current?.key !== detailKey || !current.booking) {
        return current
      }

      return { ...current, booking: updater(current.booking) }
    })

    setNotice('')
  }

  function updateAllocation(itemIndex, rawValue) {
    const item = selectedBooking.items[itemIndex]
    const rationMaximum = item.rationed && item.rationLimit != null
      ? item.rationLimit / 100
      : Number.POSITIVE_INFINITY
    const quantity = Math.min(
      item.requested,
      item.stock,
      rationMaximum,
      Math.round(Math.max(0, Number(rawValue) || 0) * (item.unit === 'pcs' ? 1 : 100)) / (item.unit === 'pcs' ? 1 : 100),
    )

    updateSelectedBooking((booking) => ({
      ...booking,
      items: booking.items.map((row, index) =>
        index === itemIndex ? { ...row, allocated: quantity } : row,
      ),
    }))
  }

  async function confirmPickup() {
    if (decisionBlocked || pickupInFlight.current || !selectedBooking || selectedBooking.status !== 'Ready for pickup' || !pickupDraftActive) return

    let intent

    try {
      intent = createPickupIntent(selectedBooking, pickupQuantities, pickupDraft.notes)

      // Keep the exact payload/version/key before the first network request.
      savePickupAttempt(profileId, intent)

      setPickupRecovery(loadPickupAttempts(profileId))
    } catch (error) {
      setNotice({
        message: intent
          ? 'Pickup was not sent because this browser could not save a recovery copy. Allow this site to store data, then try again.'
          : `Pickup was not sent. ${error.message}`,
        role: 'alert',
      })

      return
    }

    await checkPickup(intent)
  }

  async function checkPickup(intent) {
    if (pickupInFlight.current) return

    pickupInFlight.current = true

    const controller = new AbortController()

    pickupController.current = controller

    setSaving('pickup')
    setNotice('')
    setPickupFailureCode('')

    try {
      const result = await bookingClient.pickup(intent, { signal: controller.signal })

      controller.signal.throwIfAborted()

      try {
        clearPickupAttempt(profileId, intent.operationId)

        setNotice(`${intent.requestReference}: pickup saved as ${result.status}.`)
      } catch {
        setNotice({ message: `${intent.requestReference}: pickup is confirmed, but this browser could not clear its saved check. Retrying the same check is safe.`, role: 'alert' })
      }

      setPickupRecovery(loadPickupAttempts(profileId))
      setPickupDraft(null)
      refreshBookings()
    } catch (error) {
      if (controller.signal.aborted) return

      setNotice({ message: error.message, role: 'alert' })
      setPickupFailureCode(error.code ?? 'PICKUP_UNCERTAIN')
    } finally {
      pickupInFlight.current = false
      setSaving(false)
    }
  }

  function discardPickupCheck(operationKey) {
    if (pickupInFlight.current || !window.confirm('Discard this saved pickup check? This does not undo a saved pickup. Check the current booking before starting another handover.')) return

    try {
      clearPickupAttempt(profileId, operationKey)
      setPickupRecovery(loadPickupAttempts(profileId))
      setPickupFailureCode('')
      setNeedsRefresh(true)
      setNotice('Saved check discarded. Refresh and review the booking before another operation.')
    } catch {
      setNotice({ message: 'This browser could not clear the saved pickup check. Keep it and retry after allowing storage.', role: 'alert' })
    }
  }

  async function signInForPickup() {
    try {
      await onSignIn()
    } catch {
      setNotice({ message: 'Unable to sign out. Try again. The saved pickup check is kept.', role: 'alert' })
    }
  }

  async function saveDecision(action) {
    if (decisionBlocked || !selectedBooking) return

    if (action === 'approved' && !selectedBooking.items.some((item) => item.allocated > 0)) {
      setNotice('Allocate at least one available item before approving this request.')

      return
    }

    if (action === 'denied' && !selectedBooking.staffNotes.trim()) {
      setNotice('Enter a reason for disapproval before submitting your decision.')

      return
    }

    setSaving(true)

    setNotice('')

    try {
      const decisionBooking = {
        ...selectedBooking,
        denialReason: action === 'denied' ? selectedBooking.staffNotes : selectedBooking.denialReason,
      }

      await bookingClient.decide(decisionBooking, action)

      setNotice(`${selectedBooking.requestNumber}: ${bookingStatuses[action]}.`)

      refreshBookings()
    } catch (error) {
      setNotice(error.message)

      setNeedsRefresh(true)
    } finally {
      setSaving(false)
    }
  }

  async function cancelBooking(action) {
    if (decisionBlocked || !canCancel || (action === 'expire' && !canExpire)) return

    if (!cancellationReason.trim()) {
      setNotice({ message: cancellationReasonRequired, role: 'alert', field: 'cancellation-reason' })

      return
    }

    setSaving(action)

    setNotice('')

    try {
      await bookingClient.cancel(selectedBooking, action, cancellationReason)

      const outcome = action === 'expire' ? 'Expired, reservation released.' : 'Cancelled.'

      setNotice({ message: `${selectedBooking.requestNumber}: ${outcome}`, role: 'status' })

      setCancellationDraft(null)

      refreshBookings()
    } catch (error) {
      setNotice({ message: error.message, role: 'alert' })

      setNeedsRefresh(true)
    } finally {
      setSaving(false)
    }
  }

  function selectBooking(booking) {
    setSelectedId(booking.id)
    setNotice('')
  }

  return (
    <div className="equipment-app">
      <main className="booking-page" id="booking-review">
        <section className="page-title-row">
          <div>
            <h1>Booking review</h1>
            <p>Review student request slips, check stock, and communicate your decision.</p>
          </div>
          <button className="prepare-button" disabled={loading || saving} onClick={refreshBookings} type="button">
            {loading ? 'Loading...' : 'Refresh bookings'}
          </button>
        </section>

        {loadError && <p className="decision-notice" role="alert">{loadError}</p>}
        {notice && !reasonInvalid && (
          <p className="decision-notice" role={notice.role ?? 'status'} ref={notice.role ? cancellationNotice : null} tabIndex={notice.role ? -1 : undefined}>
            {notice.message ?? notice}
          </p>
        )}
        {saving && <p className="decision-notice" role="status">{saving === 'pickup' ? 'Checking pickup...' : saving === 'cancel' ? 'Cancelling…' : saving === 'expire' ? 'Expiring…' : 'Saving decision...'}</p>}
        {needsRefresh && <p role="alert">Refresh bookings before submitting another decision.</p>}

        {pickupRecovery.error && <div className="decision-notice" role="alert">
          <p>{pickupRecovery.error}</p>
          <button className="prepare-button" type="button" disabled={Boolean(saving)} onClick={() => setPickupRecovery(loadPickupAttempts(profileId))}>Retry saved pickup checks</button>
        </div>}

        {pickupRecovery.attempts.length > 0 && <section className="decision-notice" aria-label="Unconfirmed pickups">
          <h2>Unconfirmed pickups</h2>
          <p>A pickup may already be saved. Check its original operation before making another handover.</p>
          {pickupRecovery.attempts.map((saved) => <div key={saved.operationKey}>
            {saved.intent ? <>
              <Link to={`/inventory/admin?request=${saved.intent.requestId}`}>{saved.intent.requestReference}</Link>{' '}
              <button className="prepare-button" type="button" disabled={Boolean(saving)} onClick={() => checkPickup(saved.intent)}>Check pickup status</button>{' '}
            </> : <p>A saved pickup could not be read. Check the lab records before discarding it.</p>}
            <button className="prepare-button" type="button" disabled={Boolean(saving)} onClick={() => discardPickupCheck(saved.operationKey)}>Discard saved pickup check</button>
          </div>)}
          {pickupFailureCode === 'SESSION_EXPIRED' && <button className="prepare-button" type="button" disabled={Boolean(saving)} onClick={signInForPickup}>Sign in again</button>}
        </section>}

        <section aria-label="Booking review workspace" className="booking-workspace">
          <aside aria-label="Student bookings" className="booking-list-panel">
            <div className="list-panel-heading">
              <h2>Student bookings</h2>
              <span>{loading ? 'Loading…' : `${total} matching requests`}</span>
            </div>

            <label className="search-field">
              <svg aria-hidden="true" viewBox="0 0 20 20">
                <circle cx="8.5" cy="8.5" r="5.5" />
                <path d="m13 13 4 4" />
              </svg>
              <input
                onChange={(event) => updateQuery(event.target.value)}
                placeholder="Search name, student no., or request ID"
                type="search"
                value={query}
              />
            </label>

            <div aria-label="Filter bookings" className="filter-tabs">
              {['All', 'Pending'].map((option) => (
                <button
                  aria-pressed={filter === option}
                  className={filter === option ? 'filter-chip active' : 'filter-chip'}
                  key={option}
                  onClick={() => updateFilter(option)}
                  type="button"
                >
                  {option}
                </button>
              ))}
              <label className="status-filter">
                <span className="visually-hidden">Filter by status</span>
                <select
                  aria-label="Filter by status"
                  className={statusFilters.includes(filter) ? 'active' : undefined}
                  onChange={(event) => updateFilter(event.target.value || 'All')}
                  value={statusFilters.includes(filter) ? filter : ''}
                >
                  <option value="">Status</option>
                  {statusFilters.map((status) => <option key={status} value={status}>{status}</option>)}
                </select>
              </label>
            </div>

            <div className="sort-controls" aria-label="Sort bookings">
              <label className="sort-field">
                <span>Sort by:</span>
                <select
                  aria-label="Sort by"
                  onChange={(event) => updateSort(event.target.value)}
                  value={sortBy}
                >
                  {sortOptions.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
              <button
                aria-label={`Sort direction: ${sortDir === 'asc' ? activeSortOption.ascLabel : activeSortOption.descLabel}`}
                className="sort-direction-button"
                onClick={() => updateSort(sortBy, sortDir === 'asc' ? 'desc' : 'asc')}
                type="button"
              >
                {sortDir === 'asc' ? `↑ ${activeSortOption.ascLabel}` : `↓ ${activeSortOption.descLabel}`}
              </button>
            </div>

            <div className="booking-rows">
              {visibleBookings.map((booking) => (
                <button
                  aria-current={selectedId === booking.id ? 'true' : undefined}
                  className={`booking-row ${selectedId === booking.id ? 'selected' : ''}`}
                  disabled={saving || loading}
                  key={booking.id}
                  onClick={() => selectBooking(booking)}
                  type="button"
                >
                  <span className="booking-row-top">
                    <strong>{booking.studentName}</strong>
                    <BookingStatus status={booking.status} />
                  </span>
                  <span className="booking-row-meta">{booking.requestNumber} · {booking.submittedAt}</span>
                  <span className="booking-row-pickup">Pickup: {booking.pickupLabel}</span>
                  {selectedId === booking.id && <span className="selected-indicator">Selected →</span>}
                </button>
              ))}
              {visibleBookings.length === 0 && (
                <div className="no-bookings">{loading ? 'Loading bookings...' : loadError ? 'Bookings could not be loaded.' : (query.trim() || filter !== 'All') ? 'No bookings match these filters.' : 'No bookings have been submitted yet.'}</div>
              )}
            </div>

            <div className="list-pagination">
              <span>Showing {rangeStart}–{rangeEnd} of {total}</span>
              <div>
                <button
                  aria-label="Previous page"
                  disabled={loading || page <= 1}
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                  type="button"
                >
                  ‹
                </button>
                <span>{page} / {totalPages}</span>
                <button
                  aria-label="Next page"
                  disabled={loading || page >= totalPages}
                  onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                  type="button"
                >
                  ›
                </button>
              </div>
            </div>
          </aside>

          {selectedBooking ? (
            <section aria-label="Selected booking details" className="review-panel">
              <div className="request-heading">
                <div>
                  <h2>Request {selectedBooking.requestNumber}</h2>
                  {selectedBooking.status === 'Cancelled' && cancellation && (
                    <div className="booking-cancellation-details">
                      <p>{cancellation.kind === 'expired' ? 'Expired — not picked up'
                        : cancellation.byOwner ? 'Cancelled by the student' : 'Cancelled by lab staff'}
                        {cancellation.at && ` · ${formatStudentDate(manilaToday(new Date(cancellation.at)))}`}
                      </p>
                      {cancellation.reason && <p>Reason: {cancellation.reason}</p>}
                    </div>
                  )}
                </div>
                <div className="review-state">
                  <span>{selectedBooking.status === 'Pending' ? 'Awaiting staff decision' : 'Saved request status'}</span>
                  <BookingStatus status={selectedBooking.status} />
                </div>
              </div>

              <div className="student-details">
                <div><span>Student name</span><strong>{selectedBooking.studentName}</strong></div>
                <div><span>Student number</span><strong>{selectedBooking.studentNumber}</strong></div>
                <div><span>Email address</span><strong>{selectedBooking.email}</strong></div>
                <div><span>Requester category</span><strong>{selectedBooking.category}</strong></div>
                <div><span>Submitted</span><strong>{selectedBooking.submittedAt}</strong></div>
                <div><span>Pickup date</span><strong>{selectedBooking.pickupAt}</strong></div>
                <div><span>Expected return</span><strong>{selectedBooking.returnAt}</strong></div>
                <div><span>Course / purpose</span><strong>{selectedBooking.purpose}</strong></div>
              </div>

              <div className="equipment-section">
                <div className="equipment-section-heading">
                  <h3>Requested equipment &amp; materials</h3>
                  <span>
                    {detailLoading
                      ? 'Loading line items...'
                      : detailError
                        ? detailError
                        : `${selectedBooking.items.length} line items · Current available stock`}
                  </span>
                </div>
                <div className="equipment-table-wrap">
                  <table className="equipment-table">
                    <thead>
                      <tr>
                        <th>Item</th>
                        <th>Category</th>
                        <th>Requested qty.</th>
                        <th>Available stock</th>
                        <th>{selectedBooking.status === 'Ready for pickup' ? 'Approved qty.' : 'Approve / allocate qty.'}</th>
                        {selectedBooking.status === 'Ready for pickup' && <th>Actual issued qty.</th>}
                        <th>Availability</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedBooking.items.map((item, index) => {
                        const outOfStock = item.stock === 0
                        const rationed = item.rationed && item.rationLimit != null
                        const editable = selectedBooking.status === 'Pending' && !decisionBlocked

                        return (
                          <tr className={outOfStock && selectedBooking.status === 'Pending' ? 'out-of-stock-row' : ''} key={item.id}>
                            <td><strong>{item.name}<RationingNote item={item} /></strong></td>
                            <td>{item.category}</td>
                            <td>{item.requested} {item.unit}</td>
                            <td><strong className={outOfStock ? 'zero-stock' : ''}>{item.stock.toLocaleString()} {item.unit}</strong></td>
                            <td>
                              <label className="allocation-cell">
                                <span className="visually-hidden">{`Approve quantity of ${item.name}`}</span>
                                <input
                                  aria-label={`Approve quantity of ${item.name}`}
                                  disabled={!editable}
                                  max={Math.min(item.stock, item.requested, item.rationed && item.rationLimit != null
                                    ? item.rationLimit / 100 : Number.POSITIVE_INFINITY)}
                                  step={item.unit === 'pcs' ? 1 : 0.01}
                                  min="0"
                                  onChange={(event) => updateAllocation(index, event.target.value)}
                                  type="number"
                                  value={item.allocated}
                                />
                                <span>{item.unit}</span>
                              </label>
                            </td>
                            {selectedBooking.status === 'Ready for pickup' && (
                              <td>
                                <label className="allocation-cell">
                                  <span className="visually-hidden">{`Actual issued quantity of ${item.name}`}</span>
                                  <input
                                    aria-label={`Actual issued quantity of ${item.name}`}
                                    disabled={Boolean(saving || pickupBlocked)}
                                    max={item.allocated}
                                    step={item.unit === 'pcs' ? 1 : 0.01}
                                    min="0"
                                    onChange={(event) => {
                                      const raw = Math.max(0, Number(event.target.value) || 0)
                                      const quantity = Math.min(item.allocated, item.unit === 'pcs'
                                        ? Math.floor(raw)
                                        : Math.round(raw * 100) / 100)
                                      setPickupDraft((draft) => draft?.id === selectedBooking.id ? {
                                        ...draft,
                                        quantities: { ...draft.quantities, [item.id]: quantity },
                                      } : draft)
                                      setNotice('')
                                    }}
                                    type="number"
                                    value={pickupQuantities[item.id] ?? item.allocated}
                                  />
                                  <span>{item.unit}</span>
                                </label>
                              </td>
                            )}
                            <td>
                              {selectedBooking.status !== 'Pending' ? (
                                <span className={`availability ${item.allocated > 0 ? 'available' : 'unavailable'}`}>
                                  {item.allocated > 0 ? `Approved: ${item.allocated} ${item.unit}` : 'Not allocated'}
                                </span>
                              ) : outOfStock ? (
                                <span className="availability unavailable"><span aria-hidden="true">ⓘ</span> Out of stock</span>
                              ) : rationed ? (
                                <span className="availability rationed" title={item.rationExplanation || 'This item has a per-request quantity policy'}>
                                  <span aria-hidden="true">ⓘ</span> Rationed · {item.rationLimit != null ? `${item.rationLimit / 100} ${item.unit} cap` : 'Policy applies'}
                                </span>
                              ) : (
                                <span className="availability available"><span aria-hidden="true">✓</span> Available</span>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="decision-fields">
                <label>
                  <span>Decision notes (required for disapproval)</span>
                  <textarea
                    disabled={selectedBooking.status !== 'Pending' || decisionBlocked}
                    onChange={(event) => updateSelectedBooking((booking) => ({ ...booking, staffNotes: event.target.value }))}
                    placeholder="Add allocation notes or explain why the request is disapproved..."
                    rows="2"
                    maxLength={2000}
                    value={selectedBooking.status === 'Disapproved' ? selectedBooking.denialReason : selectedBooking.staffNotes}
                  />
                </label>
                {selectedBooking.status === 'Ready for pickup' && (
                  <label>
                    <span>{pickupReduced ? 'Pickup reduction reason (required)' : 'Pickup confirmation notes (optional)'}</span>
                    <textarea
                      disabled={Boolean(saving || pickupBlocked)}
                      onChange={(event) => {
                        setPickupDraft((draft) => draft?.id === selectedBooking.id ? { ...draft, notes: event.target.value } : draft)
                        setNotice('')
                      }}
                      placeholder="Record any reduced handover or physical confirmation..."
                      rows="2"
                      maxLength={2000}
                      value={selectedPickup?.notes ?? (pickupDraftActive ? pickupDraft.notes : '')}
                    />
                  </label>
                )}
                {canCancel && (
                  <div>
                    <label htmlFor="booking-cancellation-reason"><span>Cancellation reason (required)</span></label>
                    <textarea
                      id="booking-cancellation-reason"
                      required
                      disabled={Boolean(decisionBlocked)}
                      aria-invalid={reasonInvalid || undefined}
                      aria-describedby={reasonInvalid ? 'booking-cancellation-error' : undefined}
                      rows={2}
                      maxLength={2000}
                      value={cancellationReason}
                      onChange={(event) => {
                        setCancellationDraft({ id: selectedBooking.id, reason: event.target.value })
                        if (reasonInvalid && event.target.value.trim()) setNotice('')
                      }}
                    />
                    {reasonInvalid && <p id="booking-cancellation-error" role="alert" ref={cancellationNotice} tabIndex={-1}>{notice.message}</p>}
                  </div>
                )}
              </div>

              <footer className={canCancel ? 'review-footer booking-cancellation-footer' : 'review-footer'}>
                <div className="next-step">
                  <div>
                    {selectedBooking.status === 'Ready for pickup' ? (
                      <button
                        className="prepare-button"
                        disabled={saving || decisionBlocked || !pickupDraftActive || (pickupReduced && !pickupDraft.notes.trim())}
                        onClick={confirmPickup}
                        type="button"
                      ><span aria-hidden="true">✓</span> Confirm physical pickup</button>
                    ) : (
                      <button className="prepare-button" disabled={selectedBooking.status !== 'Approved' || decisionBlocked} onClick={() => saveDecision('ready')} type="button"><span aria-hidden="true">⬡</span> Mark ready for pickup</button>
                    )}
                  </div>
                </div>
                <div className="decision-actions">
                  <div>
                    <button
                      className="disapprove-button"
                      disabled={selectedBooking.status !== 'Pending' || decisionBlocked}
                      onClick={() => saveDecision('denied')}
                      type="button"
                    >
                      <span aria-hidden="true">×</span> Disapprove request
                    </button>
                    <button
                      className="approve-button"
                      disabled={selectedBooking.status !== 'Pending' || decisionBlocked}
                      onClick={() => saveDecision('approved')}
                      type="button"
                    >
                      <span aria-hidden="true">✓</span> Approve request
                    </button>
                  </div>
                </div>
                {canCancel && (
                  <div className="next-step booking-cancellation-actions">
                    <div>
                      <button className="disapprove-button" type="button" disabled={Boolean(decisionBlocked)} onClick={() => cancelBooking('cancel')}>
                        Cancel booking
                      </button>
                      <button className="disapprove-button" type="button" disabled={Boolean(decisionBlocked) || !canExpire}
                        aria-describedby={canExpire ? undefined : 'booking-expiry-help'} onClick={() => cancelBooking('expire')}>
                        Expire unclaimed
                      </button>
                    </div>
                    {!canExpire && <small id="booking-expiry-help">Available after {formatStudentDate(selectedBooking.pickupAt)}.</small>}
                  </div>
                )}
              </footer>
            </section>
          ) : (
            <section className="review-panel no-selection">
              <h2>No booking selected</h2>
              {detailError ? <p role="alert">{detailError}</p> : <p>{loading || detailLoading ? 'Loading bookings...' : 'Choose a request from the list to review its details.'}</p>}
            </section>
          )}
        </section>
      </main>
    </div>
  )
}

export default AdminDashboard
