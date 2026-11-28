import { useEffect, useMemo, useState } from 'react'

import { getIdToken } from '../auth/getIdToken.js'

import { createAdminInventoryClient } from '../services/adminInventory.js'

import { getInventoryState } from '../student/inventory/inventoryState.js'

import {
  filterAdminItems,
  formatQuantity,
  getItemStatus,
  itemStatuses,
  paginate,
  statusLabels,
} from './adminInventoryFilters.js'

import './adminInventory.css'

const inventoryClient = createAdminInventoryClient({ getAccessToken: getIdToken })

function StatusPill({ status }) {
  return (
    <span className={`ai-status ai-status-${status.replaceAll('_', '-')}`}>
      <span aria-hidden="true" className="ai-status-dot" />
      {statusLabels[status]}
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

function ItemDetail({ item }) {
  const { available, reserved, checkedOut, unusable } = item.stock
  const total = available + reserved + checkedOut + unusable
  const show = (amount) => formatQuantity(amount, item.quantityScale, item.unit)
  const status = getItemStatus(item)

  return (
    <section aria-label="Selected item details" className="ai-detail">
      <div className="ai-detail-heading">
        <div>
          <h2>{item.name}</h2>
          <p>{item.code}</p>
        </div>
        <StatusPill status={status} />
      </div>

      <div className="ai-balances">
        <Balance label="Good, available" value={show(available)} />
        <Balance label="Reserved" value={show(reserved)} />
        <Balance label="Borrowed" value={show(checkedOut)} />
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
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('All')
  const [status, setStatus] = useState('All')
  const [damagedOnly, setDamagedOnly] = useState(false)
  const [perPage, setPerPage] = useState(15)
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState(null)

  useEffect(() => {
    const controller = new AbortController()

    inventoryClient.load({ signal: controller.signal })
      .then((rows) => {
        if (controller.signal.aborted) return

        setItems(rows)
        setError('')
        setLoading(false)
        setSelectedId((current) => (rows.some((row) => row.id === current) ? current : null))
      })
      .catch((loadError) => {
        if (controller.signal.aborted) return

        setItems([])
        setError(loadError.message)
        setLoading(false)
      })

    return () => controller.abort()
  }, [refreshVersion])

  function refreshInventory() {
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

  function resetFilters() {
    setQuery('')
    setCategory('All')
    setStatus('All')
    setDamagedOnly(false)
    setPage(1)
  }

  const categories = useMemo(
    () => [...new Set(items.map((item) => item.categoryName))].sort((a, b) => a.localeCompare(b)),
    [items],
  )
  const filtered = useMemo(
    () => filterAdminItems(items, { query, category, status, damagedOnly }),
    [items, query, category, status, damagedOnly],
  )
  const paged = paginate(filtered, page, perPage)
  const viewState = getInventoryState({ loading, error, items })
  const selectedItem = items.find((item) => item.id === selectedId) ?? null
  const hasActiveFilters = query.trim() !== '' || category !== 'All' || status !== 'All' || damagedOnly
  const showCount = viewState === 'ready'

  return (
    <main className="ai-page" id="staff-inventory">
      <section className="ai-title-row">
        <div>
          <h1>Inventory management</h1>
          <p>See good, reserved, borrowed and damaged balances for every item.</p>
        </div>
        <button className="ai-button" disabled={loading} onClick={refreshInventory} type="button">
          {loading ? 'Loading...' : 'Refresh inventory'}
        </button>
      </section>

      <section aria-label="Inventory filters" className="ai-toolbar">
        <label className="ai-field ai-search">
          <span>Search</span>
          <input
            onChange={(event) => changeFilter(setQuery)(event.target.value)}
            placeholder="Name, code, category or type"
            type="search"
            value={query}
          />
        </label>
        <label className="ai-field">
          <span>Category</span>
          <select onChange={(event) => changeFilter(setCategory)(event.target.value)} value={category}>
            <option value="All">All categories</option>
            {categories.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label className="ai-field">
          <span>Status</span>
          <select onChange={(event) => changeFilter(setStatus)(event.target.value)} value={status}>
            <option value="All">All statuses</option>
            {itemStatuses.map((value) => <option key={value} value={value}>{statusLabels[value]}</option>)}
          </select>
        </label>
        <label className="ai-check">
          <input
            checked={damagedOnly}
            onChange={(event) => changeFilter(setDamagedOnly)(event.target.checked)}
            type="checkbox"
          />
          <span>Has damaged units</span>
        </label>
        <button className="ai-button ai-button-quiet" disabled={!hasActiveFilters} onClick={resetFilters} type="button">
          Reset filters
        </button>
      </section>

      <div className="ai-layout">
        <section aria-label="Inventory list" className="ai-list-panel">
          <div className="ai-table-scroll">
            <table className="ai-table">
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col">Category</th>
                  <th className="ai-num" scope="col">Good, available</th>
                  <th className="ai-num" scope="col">Reserved</th>
                  <th className="ai-num" scope="col">Borrowed</th>
                  <th className="ai-num" scope="col">Damaged</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {viewState === 'loading' && (
                  <tr><td className="ai-message" colSpan="7" role="status">Loading inventory...</td></tr>
                )}
                {viewState === 'error' && (
                  <tr>
                    <td className="ai-message ai-message-error" colSpan="7" role="alert">
                      <p>{error}</p>
                      <button className="ai-button" onClick={refreshInventory} type="button">Try again</button>
                    </td>
                  </tr>
                )}
                {viewState === 'empty' && (
                  <tr><td className="ai-message" colSpan="7">No inventory items have been added yet.</td></tr>
                )}
                {viewState === 'ready' && filtered.length === 0 && (
                  <tr><td className="ai-message" colSpan="7">No items match these filters.</td></tr>
                )}
                {viewState === 'ready' && paged.items.map((item) => {
                  const show = (amount) => formatQuantity(amount, item.quantityScale, item.unit)

                  return (
                    <tr
                      className={item.id === selectedId ? 'ai-selected' : ''}
                      key={item.id}
                      onClick={() => setSelectedId(item.id)}
                    >
                      <td>
                        <button
                          aria-current={item.id === selectedId ? 'true' : undefined}
                          className="ai-item-button"
                          onClick={() => setSelectedId(item.id)}
                          type="button"
                        >
                          <span className="ai-item-name">{item.name}</span>
                          <span className="ai-item-meta">{item.code} · {item.type}</span>
                        </button>
                      </td>
                      <td>{item.categoryName}</td>
                      <td className="ai-num">{show(item.stock.available)}</td>
                      <td className="ai-num">{show(item.stock.reserved)}</td>
                      <td className="ai-num">{show(item.stock.checkedOut)}</td>
                      <td className={`ai-num ${item.stock.unusable > 0 ? 'ai-damaged' : ''}`}>
                        {show(item.stock.unusable)}
                      </td>
                      <td><StatusPill status={getItemStatus(item)} /></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <footer className="ai-footer">
            <span>
              Showing <strong>{showCount ? paged.rangeStart : 0}–{showCount ? paged.rangeEnd : 0}</strong> of{' '}
              <strong>{showCount ? paged.total : 0}</strong> items
            </span>
            <label className="ai-per-page">
              <span>Per page</span>
              <select
                onChange={(event) => {
                  setPerPage(Number(event.target.value))
                  setPage(1)
                }}
                value={perPage}
              >
                <option value="15">15</option>
                <option value="25">25</option>
                <option value="50">50</option>
              </select>
            </label>
            <div aria-label="Inventory pagination" className="ai-pagination">
              <button
                aria-label="Previous page"
                disabled={!showCount || paged.page === 1}
                onClick={() => setPage(paged.page - 1)}
                type="button"
              >
                ‹
              </button>
              <span>Page {paged.page} of {paged.totalPages}</span>
              <button
                aria-label="Next page"
                disabled={!showCount || paged.page === paged.totalPages}
                onClick={() => setPage(paged.page + 1)}
                type="button"
              >
                ›
              </button>
            </div>
          </footer>
        </section>

        {selectedItem ? (
          <ItemDetail item={selectedItem} />
        ) : (
          <section aria-label="Selected item details" className="ai-detail ai-detail-empty">
            <h2>No item selected</h2>
            <p>Choose an item from the list to see its balances.</p>
          </section>
        )}
      </div>
    </main>
  )
}

export default AdminInventoryPage
