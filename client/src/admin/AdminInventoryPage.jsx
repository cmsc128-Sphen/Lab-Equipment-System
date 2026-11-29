import { useEffect, useMemo, useRef, useState } from 'react'

import { getIdToken } from '../auth/getIdToken.js'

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

function ItemDetail({ item, onClose }) {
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
        <div><dt>Catalogue state</dt><dd>{item.isActive ? 'Active' : 'Retired'}</dd></div>
      </dl>

      <div className="ai-incidents">
        <h3>Damage incidents</h3>
        <p>Not connected yet. Incident history will come from the return-inspection work (S4-27 and S4-29).</p>
      </div>
    </section>
  )
}

function AdminInventoryPage() {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [truncated, setTruncated] = useState(false)
  const [refreshVersion, setRefreshVersion] = useState(0)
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
          disabled
          title="Adding items is built in S4-21"
          type="button"
        >
          Add inventory item
        </button>
      </section>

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
                          disabled
                          title="Stock adjustment is built in S4-23"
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
        {selectedItem && <ItemDetail item={selectedItem} onClose={() => setSelectedId(null)} />}
      </div>
    </main>
  )
}

export default AdminInventoryPage
