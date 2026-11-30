import { buildMockAdminItems } from './adminInventoryMock.js'

const USE_MOCK_DATA = import.meta.env?.VITE_USE_MOCK_DATA === 'true'

// PLACEHOLDER CONTRACT: agree the real path and fields with JD before wiring.
//   GET /api/admin/inventory  ->  { items: [ ... ], total, page, limit, truncated }  (staff only, includes retired items)
//   item: {
//     id, code, name, type, categoryId, categoryName, unit, quantityScale,
//     stock: { available, reserved, checkedOut, unusable },   // integers, hundredths of the unit
//     lowStockThreshold, isActive
//   }
// If the real field names differ, change ONLY normalizeAdminItem below.
const defaultEndpoint = '/api/admin/inventory'

function bucket(raw, value, label) {
  const amount = Number(value ?? 0)

  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error(`The inventory API returned an invalid ${label} for ${raw.name ?? raw.id}.`)
  }

  return amount
}

export function normalizeAdminItem(raw) {
  if (!raw || !raw.id || !raw.name) {
    throw new Error('The inventory API returned an item without an id or name.')
  }

  const unit = raw.unit ?? 'pcs'
  const stock = raw.stock ?? {}

  return {
    id: raw.id,
    code: raw.code ?? '',
    name: raw.name,
    type: raw.type ?? 'unknown',
    categoryId: raw.categoryId ?? '',
    categoryName: raw.categoryName ?? 'Uncategorised',
    unit,
    quantityScale: raw.quantityScale ?? 100,
    stock: {
      available: bucket(raw, stock.available, 'available quantity'),
      reserved: bucket(raw, stock.reserved, 'reserved quantity'),
      checkedOut: bucket(raw, stock.checkedOut, 'borrowed quantity'),
      unusable: bucket(raw, stock.unusable, 'damaged quantity'),
    },
    lowStockThreshold: raw.lowStockThreshold ?? (unit === 'pcs' ? 200 : 5000),
    isActive: raw.isActive !== false,
    returnPolicy: raw.returnPolicy ?? null,
    updatedAt: raw.updatedAt ?? null,
  }
}

export function createAdminInventoryClient({
  getAccessToken,
  fetchImpl = (...args) => globalThis.fetch(...args),
  useMock = USE_MOCK_DATA,
  endpoint = defaultEndpoint,
} = {}) {
  return {
    async load({ signal } = {}) {
      if (useMock) return { items: buildMockAdminItems().map(normalizeAdminItem), truncated: false }

      const token = await getAccessToken()
      if (!token) throw new Error('You must be signed in to load inventory.')

      const response = await fetchImpl(endpoint, {
        headers: { Authorization: `Bearer ${token}` },
        signal,
      })

      if (response.status === 401 || response.status === 403) {
        throw new Error('You do not have access to staff inventory. Sign in again with a staff account.')
      }

      if (!response.ok) throw new Error(`Failed to load inventory (${response.status}).`)

      const body = await response.json()
      if (!Array.isArray(body.items)) throw new Error('The inventory API returned an invalid response.')

      return { items: body.items.map(normalizeAdminItem), truncated: body.truncated === true }
    },

    async adjustStock({ id, adjustmentType, quantity, expectedUpdatedAt, reason, signal } = {}) {
      if (useMock) {
        return {
          ok: true,
          result: {
            itemId: id,
            stock: { available: 0, reserved: 0, checked_out: 0, unusable: 0, total: 0 },
            updatedAt: new Date().toISOString(),
          },
        }
      }

      const token = await getAccessToken()
      if (!token) throw new Error('You must be signed in to adjust inventory.')

      const response = await fetchImpl(`${endpoint}/${encodeURIComponent(id)}/adjust`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ adjustmentType, quantity, expectedUpdatedAt, reason }),
        signal,
      })

      const body = await response.json().catch(() => ({}))

      if (!response.ok) {
        const err = new Error(body?.error?.message ?? `Failed to adjust stock (${response.status}).`)
        err.code = body?.error?.code ?? ''
        err.status = response.status
        err.currentStock = body?.error?.currentStock ?? null
        throw err
      }

      return body
    },

    async loadCategories({ signal } = {}) {
      if (useMock) {
        return [
          { id: 'glassware', name: 'Glassware', type: 'equipment' },
          { id: 'solvents', name: 'Solvents', type: 'chemical' },
          { id: 'ppe', name: 'PPE', type: 'disposable' },
        ]
      }

      const token = await getAccessToken()
      if (!token) throw new Error('You must be signed in to load categories.')

      const response = await fetchImpl('/api/admin/categories', {
        headers: { Authorization: `Bearer ${token}` },
        signal,
      })

      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(body?.error?.message ?? `Failed to load categories (${response.status}).`)
      }

      return Array.isArray(body.categories) ? body.categories : []
    },

    async createItem({
      code,
      name,
      specification,
      type,
      categoryId,
      unit,
      returnPolicy,
      location,
      initialStock,
      lowStockThreshold,
      reason,
      signal,
    } = {}) {
      if (useMock) {
        return { ok: true, item: { id: crypto.randomUUID(), code, name } }
      }

      const token = await getAccessToken()
      if (!token) throw new Error('You must be signed in to create inventory items.')

      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          code,
          name,
          specification,
          type,
          categoryId,
          unit,
          returnPolicy,
          location,
          initialStock,
          lowStockThreshold,
          reason,
        }),
        signal,
      })

      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        const err = new Error(body?.error?.message ?? `Failed to create item (${response.status}).`)
        err.code = body?.error?.code ?? ''
        throw err
      }

      return body
    },
  }
}
