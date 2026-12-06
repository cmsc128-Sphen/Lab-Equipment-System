// Staff API contract; quantities remain integer hundredths throughout this adapter.
//   GET /api/admin/inventory  ->  { items: [ ... ], total, page, limit, truncated }  (staff only, includes retired items)
//   item: {
//     id, code, name, type, categoryId, categoryName, unit, quantityScale,
//     stock: { available, reserved, checkedOut, unusable },   // integers, hundredths of the unit
//     lowStockThreshold, isActive
//   }
// If the real field names differ, change ONLY normalizeAdminItem below.
const defaultEndpoint = '/api/admin/inventory'
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function bucket(raw, value, label) {
  const amount = Number(value ?? 0)

  if (!Number.isSafeInteger(amount) || amount < 0) {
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
    specification: raw.specification ?? '',
    location: raw.location ?? '',
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    unit,
    quantityScale: raw.quantityScale ?? 100,
    stock: {
      available: bucket(raw, stock.available, 'available quantity'),
      reserved: bucket(raw, stock.reserved, 'reserved quantity'),
      checkedOut: bucket(raw, stock.checkedOut, 'borrowed quantity'),
      unusable: bucket(raw, stock.unusable, 'damaged quantity'),
    },
    lowStockThreshold: raw.lowStockThreshold ?? (unit === 'pcs' ? 200 : 5000),
    rationed: Boolean(raw.isRationed ?? raw.rationed),

    rationExplanation: typeof (raw.rationNote ?? raw.rationExplanation) === 'string'
      ? raw.rationNote ?? raw.rationExplanation : '',
    isActive: raw.isActive !== false,
    returnPolicy: raw.returnPolicy ?? null,
    isRationed: (raw.isRationed ?? raw.rationed) === true,
    rationLimit: raw.rationLimit ?? null,
    rationNote: raw.rationNote ?? raw.rationExplanation ?? '',
    updatedAt: raw.updatedAt ?? null,
  }
}

export function createAdminInventoryClient({
  getAccessToken,
  fetchImpl = (...args) => globalThis.fetch(...args),
  endpoint = defaultEndpoint,
} = {}) {
  async function mutateLifecycle({ id, action, payload, signal, uncertainCode, validateResult }) {
    const token = await getAccessToken()
    if (!token) throw new Error('You must be signed in to manage inventory policies.')

    let response

    try {
      response = await fetchImpl(`${endpoint}/${encodeURIComponent(id)}/${action}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
      })
    } catch {
      throw Object.assign(new Error('The saved result is unknown. Retry this same operation to confirm it safely.'), {
        code: uncertainCode,
      })
    }

    const body = await response.json().catch(() => ({}))

    if (!response.ok) {
      const error = new Error(body?.error?.message ?? `Failed to save inventory policy (${response.status}).`)
      error.code = body?.error?.code ?? ''
      error.status = response.status
      throw error
    }

    const result = body?.result
    if (body?.ok !== true || result?.itemId !== id || result?.operationId !== payload.operationId
      || typeof result.updatedAt !== 'string' || !Number.isFinite(Date.parse(result.updatedAt))
      || typeof result.replayed !== 'boolean' || !validateResult(result)) {
      throw Object.assign(new Error('The saved result is unknown. Retry this same operation to confirm it safely.'), {
        code: uncertainCode,
      })
    }

    return result
  }

  return {
    async load({ signal } = {}) {
      const token = await getAccessToken()
      if (!token) throw new Error('You must be signed in to load inventory.')

      const items = []

      const seen = new Set()

      let total = null

      for (let page = 1; page <= 10000; page += 1) {
        signal?.throwIfAborted()

        const response = await fetchImpl(`${endpoint}?page=${page}&limit=200`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
        })

        if (response.status === 401 || response.status === 403) {
          throw new Error('You do not have access to staff inventory. Sign in again with a staff account.')
        }

        if (!response.ok) throw new Error(`Failed to load inventory (${response.status}).`)

        const body = await response.json()

        if (!Array.isArray(body.items) || body.items.length > 200 || body.page !== page || body.limit !== 200
          || !Number.isSafeInteger(body.total) || body.total < 0 || body.total > 2000000
          || typeof body.truncated !== 'boolean' || (total !== null && total !== body.total)) {
          throw new Error('Inventory changed or could not be loaded completely. Refresh inventory.')
        }

        total = body.total

        for (const raw of body.items) {
          const item = normalizeAdminItem(raw)

          if (seen.has(item.id)) throw new Error('Inventory changed while loading. Refresh inventory.')

          seen.add(item.id)

          items.push(item)
        }

        if (!body.truncated && items.length === total) return { items, truncated: false }

        if (!body.items.length || !body.truncated || items.length >= total) break
      }

      throw new Error('Inventory could not be loaded completely. Refresh inventory.')
    },

    async adjustStock({ id, adjustmentType, quantity, expectedUpdatedAt, reason, operationId, signal } = {}) {
      const token = await getAccessToken()
      if (!token) throw new Error('You must be signed in to adjust inventory.')

      let response

      try {
        response = await fetchImpl(`${endpoint}/${encodeURIComponent(id)}/adjust`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ adjustmentType, quantity, expectedUpdatedAt, reason, operationId }),
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
        })
      } catch {
        throw Object.assign(new Error('The adjustment outcome is unknown. Retry this same change to confirm it safely.'), { code: 'ADJUST_UNCERTAIN' })
      }

      const body = await response.json().catch(() => ({}))

      if (!response.ok) {
        const err = new Error(body?.error?.message ?? `Failed to adjust stock (${response.status}).`)
        err.code = body?.error?.code ?? ''
        err.status = response.status
        err.currentStock = body?.error?.currentStock ?? null
        throw err
      }

      if (body?.ok !== true || body.result?.itemId !== id || typeof body.result.updatedAt !== 'string') {
        throw Object.assign(new Error('The adjustment outcome is unknown. Retry this same change to confirm it safely.'), { code: 'ADJUST_UNCERTAIN' })
      }

      return body
    },

    async updateItem({ id, expectedUpdatedAt, operationId, name, specification, location, lowStockThreshold, tags,
        rationed, rationLimit, rationExplanation, reason, signal } = {}) {
      const token = await getAccessToken()
      if (!token) throw new Error('You must be signed in to edit inventory items.')

      signal?.throwIfAborted()

      let response

      try {
        response = await fetchImpl(`${endpoint}/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          // Undefined fields are dropped by JSON.stringify, so only changed fields are sent.
          body: JSON.stringify({ name, specification, location, lowStockThreshold, tags, rationed, rationLimit,
            rationExplanation, reason, expectedUpdatedAt, operationId }),
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
        })
      } catch {
        throw Object.assign(new Error('The edit outcome is unknown. Retry this same change to confirm it safely.'), { code: 'EDIT_UNCERTAIN' })
      }

      const body = await response.json().catch(() => ({}))

      if (!response.ok) {
        const err = new Error(body?.error?.message ?? `Failed to edit item (${response.status}).`)
        err.code = body?.error?.code ?? ''
        err.status = response.status
        err.currentItem = body?.error?.currentItem ?? null
        throw err
      }

      if (body?.ok !== true || body.result?.itemId !== id || body.result?.operationId !== operationId
        || typeof body.result.updatedAt !== 'string' || !Number.isFinite(Date.parse(body.result.updatedAt))
        || typeof body.result.replayed !== 'boolean') {
        throw Object.assign(new Error('The edit outcome is unknown. Retry this same change to confirm it safely.'), { code: 'EDIT_UNCERTAIN' })
      }

      return body
    },

    async setRationing({ id, operationId, expectedUpdatedAt, isRationed, rationLimit, rationNote, reason, signal } = {}) {
      return mutateLifecycle({
        id,
        action: 'rationing',
        payload: { operationId, expectedUpdatedAt, isRationed, rationLimit, rationNote, reason },
        signal,
        uncertainCode: 'RATIONING_UNCERTAIN',
        validateResult: (result) => result.policy?.isRationed === isRationed
          && result.policy.rationLimit === rationLimit && result.policy.rationNote === rationNote,
      })
    },

    async setActive({ id, operationId, expectedUpdatedAt, isActive, reason, signal } = {}) {
      return mutateLifecycle({
        id,
        action: 'active',
        payload: { operationId, expectedUpdatedAt, isActive, reason },
        signal,
        uncertainCode: 'CATALOGUE_STATE_UNCERTAIN',
        validateResult: (result) => result.isActive === isActive && uuidPattern.test(result.auditId ?? ''),
      })
    },

    async loadAudit(id, { signal } = {}) {
      const token = await getAccessToken()
      if (!token) throw new Error('You must be signed in to load inventory history.')

      const response = await fetchImpl(`${endpoint}/${encodeURIComponent(id)}/audit?page=1&limit=20`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      })
      const body = await response.json().catch(() => ({}))

      if (!response.ok) {
        const error = new Error(body?.error?.message ?? `Failed to load inventory history (${response.status}).`)
        error.code = body?.error?.code ?? ''
        error.status = response.status
        throw error
      }

      if (!Array.isArray(body.entries) || body.entries.length > 20 || body.page !== 1 || body.limit !== 20
        || !Number.isSafeInteger(body.total) || body.total < body.entries.length
        || typeof body.truncated !== 'boolean'
        || body.entries.some((entry) => entry.item_id !== id || !uuidPattern.test(entry.id ?? '')
          || typeof entry.action !== 'string' || typeof entry.actor_name !== 'string'
          || typeof entry.reason !== 'string' || typeof entry.created_at !== 'string'
          || !Number.isFinite(Date.parse(entry.created_at)))) {
        throw new Error('Inventory history could not be verified. Refresh and retry.')
      }

      return body
    },

    async loadCategories({ signal } = {}) {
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

      if (body?.ok !== true || !body.item?.id || body.item.code !== code || body.item.name !== name) {
        throw new Error('Unable to confirm creation. Check whether this item code exists before trying again.')
      }

      return body
    },
  }
}
