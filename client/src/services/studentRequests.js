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
    statusKey: row.status,
    status: studentRequestStatuses[row.status],
    staffNotes: row.staff_notes || '',
    denialReason: row.denial_reason || '',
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
      || !Number.isSafeInteger(line.qty_approved) || line.qty_approved < 0) {
      throw new Error('The request service returned invalid item details.')
    }

    return {
      id: line.id,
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

export function createStudentRequestClient({ getAccessToken, fetchImpl = fetch }) {
  async function request(path, { signal } = {}) {
    const token = await getAccessToken()
    if (!token) throw new Error('Sign in again to view your requests.')

    const timeout = AbortSignal.timeout(15000)
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    let response

    try {
      response = await fetchImpl(`/api/bookings${path}`, {
        signal: requestSignal,
        cache: 'no-store',
        headers: { Authorization: `Bearer ${token}` },
      })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new Error('Could not reach the request service. Try again.')
    }

    const body = await response.json().catch(() => null)
    if (!response.ok) {
      throw new Error(body?.error?.message || 'Unable to load your requests. Try again.')
    }

    return body
  }

  return {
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
      if (!validRequest(body?.request)) {
        throw new Error('The request service returned invalid request details.')
      }

      return { ...toRequest(body.request), items: toItems(body.request.items) }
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
