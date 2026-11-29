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
// Display matches the design: whole pieces, and up to two decimals without trailing zeros.
export function formatQuantity(amount, quantityScale = 100, unit = 'pcs') {
  const value = amount / quantityScale

  if (unit === 'pcs') return `${Math.round(value).toLocaleString()} pcs`

  return `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${unit}`
}

// The design shows "Not returnable" instead of a borrowed amount for chemicals
// and disposables. Use the item's return policy when the API provides one;
// until then, only equipment is treated as returnable.
export function isReturnable(item) {
  if (typeof item.returnPolicy === 'string') return item.returnPolicy === 'returnable'

  return item.type === 'equipment'
}

// Active items, including out-of-stock ones, offer "Adjust stock" so staff can restock them.
// Retired items offer "View item" only (reactivation is a separate action, S4-25).
export function rowAction(item) {
  return getItemStatus(item) === 'retired' ? 'view' : 'adjust'
}

export function filterAdminItems(
  items,
  { query = '', type = 'All', category = 'All', status = 'All', damagedOnly = false } = {},
) {
  const normalizedQuery = query.trim().toLowerCase()

  return items.filter((item) => {
    const matchesQuery =
      !normalizedQuery ||
      [item.name, item.code, item.categoryName, item.type].some((value) =>
        String(value ?? '').toLowerCase().includes(normalizedQuery),
      )
    const matchesType = type === 'All' || item.type === type
    const matchesCategory = category === 'All' || item.categoryName === category
    const matchesStatus = status === 'All' || getItemStatus(item) === status
    const matchesDamaged = !damagedOnly || item.stock.unusable > 0

    return matchesQuery && matchesType && matchesCategory && matchesStatus && matchesDamaged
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

// Numbered page buttons: all pages when few, otherwise 1 … current-1 current current+1 … last.
export function pageNumbers(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1)

  const wanted = [...new Set([1, total, current - 1, current, current + 1])]
    .filter((page) => page >= 1 && page <= total)
    .sort((a, b) => a - b)
  const result = []

  wanted.forEach((page, index) => {
    if (index > 0 && page - wanted[index - 1] > 1) result.push('…')
    result.push(page)
  })

  return result
}
