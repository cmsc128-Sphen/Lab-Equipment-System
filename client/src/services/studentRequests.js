export const studentRequestStatuses = {
  pending: 'Pending',
  approved: 'Approved',
  ready: 'Ready for pickup',
  denied: 'Disapproved',
  cancelled: 'Cancelled',
  claimed: 'Borrowed',
  return_pending: 'Return pending',
  closed: 'Returned',
}

function cancellationUnavailable() {
  return Object.assign(new Error("We couldn't confirm the cancellation. Refresh to see the current status before trying again."), {
    code: 'CANCEL_UNAVAILABLE',
  })
}

function validRequest(row) {
  return row && typeof row.id === 'string'
    && typeof row.request_no === 'string'
    && typeof row.subject === 'string'
    && typeof row.purpose === 'string'
    && typeof row.borrow_date === 'string'
    && typeof row.return_date === 'string'
    && typeof row.created_at === 'string'
    && Object.hasOwn(studentRequestStatuses, row.status)
}

function toRequest(row) {
  if (!validRequest(row)) {
    throw new Error('The request service returned invalid request details.')
  }

  return {
    id: row.id,
    reference: row.request_no,
    subject: row.subject,
    purpose: row.purpose,
    borrowDate: row.borrow_date,
    returnDate: row.return_date,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    statusKey: row.status,
    status: studentRequestStatuses[row.status],
    staffNotes: row.staff_notes || '',
    denialReason: row.denial_reason || '',
    pickupInstructions: row.pickup_instructions ?? '',
    cancellation: row.cancellation_kind ? {
      kind: row.cancellation_kind, reason: row.cancellation_reason ?? '', at: row.cancelled_at,
      byOwner: Boolean(row.cancelled_by_owner),
    } : null,
  }
}

function toItems(lines) {
  if (!Array.isArray(lines)) {
    throw new Error('The request service returned invalid item details.')
  }

  return lines.map((line) => {
    if (!line || typeof line.id !== 'string' || typeof line.item_name !== 'string'
      || typeof line.unit !== 'string' || line.quantity_scale !== 100
      || !Number.isSafeInteger(line.qty_requested) || line.qty_requested < 1
      || !Number.isSafeInteger(line.qty_approved) || line.qty_approved < 0 || line.qty_approved > line.qty_requested) {
      throw new Error('The request service returned invalid item details.')
    }

    return {
      id: line.id,
      itemId: typeof line.item_id === 'string' ? line.item_id : undefined,
      quantity: line.qty_requested,
      name: line.item_name,
      unit: line.unit,
      requested: line.qty_requested / 100,
      approved: line.qty_approved / 100,
      remark: line.aid_remark || '',
    }
  })
}

function toHistoryRecord(record) {
  if (!record || !record.item || !validRequest(record.request)) {
    throw new Error('The request service returned invalid history details.')
  }

  const [item] = toItems([record.item])
  const request = toRequest(record.request)

  return { ...item, request }
}

export function toActivityRequest(row) {
  const request = { ...toRequest(row), items: toItems(row.items).map((item, index) => ({ ...item, type: row.items[index].item_type })), activity: row.activity ?? null }

  if (!request.activity) {
    if (['claimed', 'return_pending', 'closed'].includes(request.statusKey)) {
      throw new Error('The request service did not return checkout details. Try again.')
    }

    return request
  }

  const activity = request.activity

  if (!Array.isArray(activity.fulfillments) || !Array.isArray(activity.chemicalUsages)
    || !Array.isArray(activity.inspections) || typeof activity.historyTruncated !== 'boolean') {
    throw new Error('The request service returned invalid activity details.')
  }

  for (const line of activity.fulfillments) {
    if (!request.items.some((item) => item.id === line.request_item_id)
      || typeof line.is_returnable !== 'boolean'
      || !['qty_issued', 'qty_returned_good', 'qty_returned_damaged', 'qty_loss_resolved', 'qty_outstanding'].every((field) =>
        Number.isSafeInteger(line[field]) && line[field] >= 0)
      || (line.is_returnable && line.qty_issued !== line.qty_returned_good + line.qty_returned_damaged + line.qty_loss_resolved + line.qty_outstanding)) {
      throw new Error('The request service returned invalid fulfillment balances.')
    }
  }

  for (const usage of activity.chemicalUsages) {
    if (!request.items.some((item) => item.id === usage.request_item_id)
      || (usage.revision && (!Number.isSafeInteger(usage.revision.used) || usage.revision.used < 0
        || !Number.isSafeInteger(usage.revision.discarded) || usage.revision.discarded < 0))) {
      throw new Error('The request service returned invalid chemical usage.')
    }

    const fulfillment = activity.fulfillments.find((line) => line.request_item_id === usage.request_item_id)

    if (!fulfillment || (usage.revision && usage.revision.used + usage.revision.discarded !== fulfillment.qty_issued)) {
      throw new Error('The request service returned inconsistent chemical usage.')
    }
  }

  if (activity.inspections.some((inspection) => typeof inspection.id !== 'string'
    || !Number.isFinite(Date.parse(inspection.created_at)) || typeof inspection.return_request?.return_no !== 'string'
    || !Array.isArray(inspection.items) || inspection.items.some((line) => typeof line.unit !== 'string'
      || !['qty_good', 'qty_damaged', 'qty_not_received'].every((field) => Number.isSafeInteger(line[field]) && line[field] >= 0)))) {
    throw new Error('The request service returned invalid inspection history.')
  }

  return request
}

export function createStudentRequestClient({ getAccessToken, fetchImpl = fetch }) {
  async function request(path, { signal, cancellation } = {}) {
    const token = await getAccessToken()
    if (!token) throw Object.assign(new Error('Sign in again to view your requests.'), { code: 'UNAUTHENTICATED' })

    const timeout = AbortSignal.timeout(15000)
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    let response

    try {
      response = await fetchImpl(`/api/bookings${path}`, {
        signal: requestSignal,
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${token}`,
          ...(cancellation && { 'Content-Type': 'application/json' }),
        },
        ...(cancellation && { method: 'POST', body: JSON.stringify(cancellation) }),
      })
    } catch (error) {
      if (signal?.aborted) throw error
      if (cancellation) throw cancellationUnavailable()
      throw new Error('Could not reach the request service. Try again.')
    }

    const body = await response.json().catch(() => null)

    if (cancellation) {
      if (response.status === 503 || body === null) throw cancellationUnavailable()
      if (!response.ok) {
        throw Object.assign(new Error(body.error?.message || 'Unable to cancel your request. Refresh and try again.'), {
          code: body.error?.code,
        })
      }
      if (body.status !== 'Cancelled') throw cancellationUnavailable()
      return body
    }

    if (response.status === 401) {
      throw Object.assign(new Error('Sign in again to view your requests.'), { code: 'UNAUTHENTICATED' })
    }

    if (response.status === 404) {
      throw Object.assign(new Error('Request not found.'), { code: 'BOOKING_NOT_FOUND' })
    }

    if (!response.ok) {
      throw new Error(body?.error?.message || 'Unable to load your requests. Try again.')
    }

    return body
  }

  return {
    async loadActivityPage({ page = 1, limit = 4, status = 'all', dateRange = 'semester', search = '', signal } = {}) {
      if (!Number.isSafeInteger(page) || page < 1 || page > 10000
        || !Number.isSafeInteger(limit) || limit < 1 || limit > 20
        || (status !== 'all' && !Object.hasOwn(studentRequestStatuses, status))
        || !['semester', 'all'].includes(dateRange) || typeof search !== 'string' || search.length > 100) {
        throw new TypeError('Request activity filters are invalid.')
      }

      const params = new URLSearchParams({ page: String(page), limit: String(limit), status, dateRange })

      if (search.trim()) params.set('search', search.trim())

      const body = await request(`/activity?${params}`, { signal })

      if (!Array.isArray(body?.requests) || !Number.isSafeInteger(body.total) || body.total < 0
        || body.page !== page || body.limit !== limit || body.requests.length > limit) {
        throw new Error('The request service returned an invalid activity list.')
      }

      return { requests: body.requests.map(toActivityRequest), total: body.total, page, limit }
    },

    async loadActivityDetail(id, options = {}) {
      if (typeof id !== 'string' || !id) throw new TypeError('A request ID is required.')

      const body = await request(`/${encodeURIComponent(id)}/activity`, options)

      if (!body?.request || body.request.id !== id || typeof body.request.updated_at !== 'string') {
        throw new Error('The request service returned invalid activity details.')
      }

      return toActivityRequest(body.request)
    },

    async loadHistory({ page = 1, limit = 4, status = 'all', dateRange = 'semester', search = '', signal } = {}) {
      if (!Number.isSafeInteger(page) || page < 1
        || !Number.isSafeInteger(limit) || limit < 1 || limit > 100
        || (status !== 'all' && !Object.hasOwn(studentRequestStatuses, status))
        || !['semester', 'all'].includes(dateRange)
        || typeof search !== 'string' || search.length > 100) {
        throw new TypeError('Request history filters are invalid.')
      }

      const params = new URLSearchParams({
        page: String(page),
        limit: String(limit),
        status,
        dateRange,
      })
      if (search.trim()) params.set('search', search.trim())

      const body = await request(`/history?${params}`, { signal })
      if (!Array.isArray(body?.records)
        || !Number.isSafeInteger(body.total) || body.total < 0
        || body.page !== page || body.limit !== limit) {
        throw new Error('The request service returned an invalid history list.')
      }

      return {
        records: body.records.map(toHistoryRecord),
        total: body.total,
        page: body.page,
        limit: body.limit,
      }
    },

    async loadPage(page = 1, options = {}) {
      if (!Number.isSafeInteger(page) || page < 1) {
        throw new TypeError('Request page must be a positive whole number.')
      }

      const body = await request(`?page=${page}`, options)
      if (!Array.isArray(body?.requests)
        || !Number.isSafeInteger(body.total) || body.total < 0
        || body.page !== page || !Number.isSafeInteger(body.limit) || body.limit < 1) {
        throw new Error('The request service returned an invalid request list.')
      }

      return { requests: body.requests.map(toRequest), total: body.total, page: body.page, limit: body.limit }
    },

    async loadDetail(id, options = {}) {
      if (typeof id !== 'string' || !id) {
        throw new TypeError('A request ID is required.')
      }

      const body = await request(`/${encodeURIComponent(id)}`, options)
      if (!validRequest(body?.request) || body.request.id !== id
        || typeof body.request.updated_at !== 'string'
        || (body.request.pickup_instructions != null && typeof body.request.pickup_instructions !== 'string')) {
        throw new Error('The request service returned invalid request details.')
      }

      return { ...toRequest(body.request), items: toItems(body.request.items) }
    },

    async cancel(id, { expectedUpdatedAt, reason }) {
      return request(`/${encodeURIComponent(id)}/cancel`, { cancellation: { expectedUpdatedAt, reason } })
    },

    async loadSummary(options = {}) {
      const body = await request('/summary', options)
      const keys = ['pendingRequests', 'readyRequests', 'borrowedItems', 'overdueItems']
      if (!body || keys.some((key) => !Number.isSafeInteger(body[key]) || body[key] < 0)) {
        throw new Error('The request service returned an invalid summary.')
      }

      return Object.fromEntries(keys.map((key) => [key, body[key]]))
    },
  }
}

export function summarizeItems(items) {
  if (!Array.isArray(items) || items.length === 0) return 'No items'
  return items.length > 1 ? `${items[0].name} + ${items.length - 1} more` : items[0].name
}

export function formatHistoryQuantity(record) {
  const hasAllocation = ['approved', 'ready', 'claimed', 'return_pending', 'closed'].includes(record.request.statusKey)

  if (hasAllocation && record.approved === 0) {
    return 'Not allocated'
  }

  const quantity = hasAllocation ? record.approved : record.requested

  const formatted = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(quantity)

  const unit = record.unit === 'pcs' ? (quantity === 1 ? 'pc' : 'pcs') : record.unit

  return `${formatted} ${unit}`
}

export function formatStudentDate(value) {
  const date = new Date(`${value}T12:00:00+08:00`)
  if (!Number.isFinite(date.getTime())) return value

  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Manila',
  }).format(date)
}
