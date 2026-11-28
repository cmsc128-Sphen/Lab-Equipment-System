// Pure helpers for the staff inventory page. No React or network code here,
// so every rule can be unit-tested on its own.

export const itemStatuses = ['available', 'low_stock', 'in_use', 'out_of_stock', 'retired']

export const statusLabels = {
  available: 'Available',
  low_stock: 'Low stock',
  in_use: 'In use',
  out_of_stock: 'Out of stock',
  retired: 'Retired',
}

// Derived from the stock buckets. If the API starts returning its own `status`,
// prefer the server value and delete this function.
export function getItemStatus(item) {
  if (!item.isActive) return 'retired'

  const { available, reserved, checkedOut } = item.stock

  if (available <= 0) return reserved + checkedOut > 0 ? 'in_use' : 'out_of_stock'
  if (available <= item.lowStockThreshold) return 'low_stock'
  return 'available'
}

// Amounts are integers in hundredths of the item's unit (25.50 mL = 2550).
export function formatQuantity(amount, quantityScale = 100, unit = 'pcs') {
  const value = amount / quantityScale

  if (unit === 'pcs') return `${Math.round(value).toLocaleString()} pcs`

  return `${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${unit}`
}

export function filterAdminItems(items, { query = '', category = 'All', status = 'All', damagedOnly = false }) {
  const normalizedQuery = query.trim().toLowerCase()

  return items.filter((item) => {
    const matchesQuery =
      !normalizedQuery ||
      [item.name, item.code, item.categoryName, item.type].some((value) =>
        String(value ?? '').toLowerCase().includes(normalizedQuery),
      )
    const matchesCategory = category === 'All' || item.categoryName === category
    const matchesStatus = status === 'All' || getItemStatus(item) === status
    const matchesDamaged = !damagedOnly || item.stock.unusable > 0

    return matchesQuery && matchesCategory && matchesStatus && matchesDamaged
  })
}

export function paginate(items, page, perPage) {
  const totalPages = Math.max(1, Math.ceil(items.length / perPage))
  const safePage = Math.min(Math.max(1, page), totalPages)
  const start = (safePage - 1) * perPage

  return {
    items: items.slice(start, start + perPage),
    page: safePage,
    totalPages,
    total: items.length,
    rangeStart: items.length ? start + 1 : 0,
    rangeEnd: Math.min(start + perPage, items.length),
  }
}
