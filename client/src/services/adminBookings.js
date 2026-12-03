export const bookingStatuses = {
    pending: 'Pending',
    approved: 'Approved',
    ready: 'Ready for pickup',
    denied: 'Disapproved',
    cancelled: 'Cancelled',
    claimed: 'Claimed',
    return_pending: 'Return pending',
    closed: 'Closed',
}

function cancellationUnavailable() {
    return Object.assign(new Error("We couldn't confirm the cancellation. Refresh to see the current status before trying again."), {
        code: 'CANCEL_UNAVAILABLE',
    })
}

function quantity(value) {
    if (!Number.isSafeInteger(value) || value < 0) {
        throw new Error('A booking contains an invalid quantity. Contact lab staff.')
    }

    return value / 100
}

export function toAdminBooking(row) {
    const snapshot = row.requester_snapshot

    if (!snapshot || !['name', 'id_number', 'email', 'requester_type'].every((key) => typeof snapshot[key] === 'string')
        || typeof row.id !== 'string' || typeof row.request_no !== 'string' || typeof row.updated_at !== 'string'
        || !bookingStatuses[row.status] || (row.lines !== undefined && !Array.isArray(row.lines))) {
        throw new Error('The booking API returned an invalid request.')
    }

    const submittedAt = new Intl.DateTimeFormat('en-PH', {
        dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila',
    }).format(new Date(row.created_at))

    return {
        id: row.id,
        requestNumber: row.request_no,
        updatedAt: row.updated_at,
        studentName: snapshot.name,
        studentNumber: snapshot.id_number,
        email: snapshot.email,
        category: snapshot.requester_type,
        submittedAt,
        pickupAt: row.borrow_date,
        pickupLabel: row.borrow_date,
        returnAt: row.return_date,
        purpose: `${row.subject} · ${row.purpose}`,
        status: bookingStatuses[row.status],
        staffNotes: row.staff_notes || '',
        denialReason: row.denial_reason || '',
        cancellation: row.cancellation_kind ? {
            kind: row.cancellation_kind, reason: row.cancellation_reason ?? '', at: row.cancelled_at,
            byOwner: Boolean(row.cancelled_by_owner),
        } : null,
        items: (row.lines || []).map((line) => {
            if (line.quantity_scale !== 100 || !line.item || !line.item.category) {
                throw new Error('A booking item could not be loaded. Refresh bookings.')
            }

            const requested = quantity(line.qty_requested)

            const stock = line.item.is_active && line.item.category.is_active ? quantity(line.item.available) : 0

            return {
                id: line.id,
                name: line.item_name,
                category: line.item.category.name,
                unit: line.unit,
                requested,
                stock,
                allocated: row.status === 'pending' ? Math.min(requested, stock) : quantity(line.qty_approved),
            }
        }),
    }
}

export function createAdminBookingClient({ getAccessToken, fetchImpl = fetch }) {
    async function request(path, options = {}, { cancellation = false } = {}) {
        const token = await getAccessToken()

        if (!token) throw new Error('Sign in again to review bookings.')

        const timeout = AbortSignal.timeout(25000)

        const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout

        let response

        try {
            response = await fetchImpl(`/api/admin/bookings${path}`, {
                ...options,
                signal,
                cache: 'no-store',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            })
        } catch (error) {
            if (options.signal?.aborted) throw error

            if (cancellation) throw cancellationUnavailable()

            throw new Error('Could not reach the booking API. Refresh bookings before trying again.')
        }

        if (response.status === 204 && !cancellation) return null

        const result = await response.json().catch(() => null)

        if (cancellation) {
            if (response.status === 503 || result === null) throw cancellationUnavailable()

            if (!response.ok) {
                throw Object.assign(new Error(result.error?.message || 'Unable to cancel the booking. Refresh bookings and try again.'), {
                    code: result.error?.code,
                })
            }

            if (result.status !== 'Cancelled') throw cancellationUnavailable()
        }

        if (!response.ok) throw new Error(result?.error?.message || 'Unable to load or save the booking. Refresh and try again.')

        return result
    }

    return {
        async load({
            page = 1,
            limit = 20,
            status = 'all',
            search = '',
            sortBy = 'created_at',
            sortDir = 'desc',
            signal,
        } = {}) {
            const params = new URLSearchParams({
                page: String(page),
                limit: String(limit),
                status,
                sortBy,
                sortDir,
            })

            if (search.trim()) {
                params.set('search', search.trim())
            }

            const result = await request(`?${params.toString()}`, { signal })

            if (!Array.isArray(result?.bookings) || !Number.isSafeInteger(result.total)
                || result.total < 0 || result.page !== page || typeof result.truncated !== 'boolean') {
                throw new Error('The booking queue could not be loaded completely. Refresh bookings.')
            }

            return {
                bookings: result.bookings.map(toAdminBooking),
                total: result.total,
                page: result.page,
                limit: result.limit ?? limit,
                truncated: result.truncated,
                sortBy: result.sortBy ?? sortBy,
                sortDir: result.sortDir ?? sortDir,
            }
        },

        async loadDetail(bookingId, { signal } = {}) {
            const result = await request(`/${bookingId}`, { signal })

            if (result?.booking?.id !== bookingId || !Array.isArray(result.booking.lines)) {
                throw new Error('The booking API returned an invalid request.')
            }

            return toAdminBooking(result.booking)
        },

        async pickup(booking, issuedQuantities, notes, operationId = crypto.randomUUID()) {
            const items = booking.items.map((item) => {
                const scaled = issuedQuantities[item.id] * 100
                const rounded = Math.round(scaled)

                if (!Number.isSafeInteger(rounded) || rounded < 0
                    || (item.unit === 'pcs' && rounded % 100 !== 0)
                    || rounded > Math.round(item.allocated * 100)) {
                    throw new Error('Issued quantities must be zero or less than the allocation, using whole quantities for pieces.')
                }

                return { requestItemId: item.id, quantity: rounded }
            })

            if (!items.some((item) => item.quantity > 0)) {
                throw new Error('Confirm at least one issued item. Use cancellation for an all-zero handover.')
            }

            const reduced = items.some((item, index) => item.quantity < Math.round(booking.items[index].allocated * 100))

            if (reduced && !notes.trim()) {
                throw new Error('Enter notes when any approved quantity is reduced during pickup.')
            }

            const result = await request(`/${booking.id}/pickup`, {
                method: 'POST',
                body: JSON.stringify({ operationId, expectedUpdatedAt: booking.updatedAt, items, notes: notes.trim() }),
            })

            if (!result?.ok || result.result?.requestId !== booking.id
                || typeof result.result?.updatedAt !== 'string'
                || typeof result.result?.replayed !== 'boolean') {
                throw new Error('The pickup result could not be confirmed. Refresh the booking before retrying.')
            }

            return result.result
        },

        async decide(booking, action) {
            const allocations = booking.items.map((item) => {
                const scaled = item.allocated * 100

                const rounded = Math.round(scaled)

                if (!Number.isFinite(scaled) || Math.abs(scaled - rounded) > 0.0001
                    || !Number.isSafeInteger(rounded) || rounded < 0
                    || (item.unit === 'pcs' && rounded % 100 !== 0)) {
                    throw new Error('Use whole quantities for pieces and at most two decimal places for chemicals.')
                }

                return { id: item.id, quantity: rounded }
            })

            return request(`/${booking.id}/decision`, {
                method: 'POST',
                body: JSON.stringify({ action, updatedAt: booking.updatedAt, allocations, staffNotes: booking.staffNotes, denialReason: booking.denialReason }),
            })
        },

        async cancel(booking, action, reason) {
            return request(`/${booking.id}/cancel`, {
                method: 'POST',
                body: JSON.stringify({ action, expectedUpdatedAt: booking.updatedAt, reason }),
            }, { cancellation: true })
        },
    }
}
