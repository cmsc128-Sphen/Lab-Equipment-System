import { toActivityRequest } from './studentRequests.js'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function mapRecord(raw) {
    if (!raw?.requester_snapshot || typeof raw.requester_snapshot.name !== 'string') throw new Error('The record service returned invalid borrower details.')

    return { ...toActivityRequest(raw), borrower: raw.requester_snapshot,
        events: raw.events ?? [], actors: raw.actors ?? [], snapshots: raw.snapshots ?? [], snapshot: raw.snapshot ?? null,
        reviewedAt: raw.reviewed_at, reviewedBy: raw.reviewed_by,
    }
}

export function createStaffHistoryClient({ getAccessToken, fetchImpl = fetch }) {
    async function read(path, signal) {
        const token = await getAccessToken()

        if (!token) throw Object.assign(new Error('Sign in again to view staff records.'), { code: 'UNAUTHENTICATED' })

        signal?.throwIfAborted()

        let response

        try {
            response = await fetchImpl(`/api/admin${path}`, { headers: { Authorization: `Bearer ${token}` },
                cache: 'no-store', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000) })
        } catch (error) {
            if (signal?.aborted) throw error

            throw new Error('Could not reach the staff service. Try again.')
        }

        const body = await response.json().catch(() => null)

        if (!response.ok || !body) throw Object.assign(new Error(response.status === 401 ? 'Your session expired. Sign in again.'
            : body?.error?.message || 'Unable to load staff records. Try again.'), { code: response.status === 401 ? 'UNAUTHENTICATED' : body?.error?.code })

        return body
    }

    async function list(path, filters, signal, records) {
        const params = new URLSearchParams(Object.entries(filters).map(([key, value]) => [key, String(value)]))

        const body = await read(`${path}?${params}`, signal)

        if (!Array.isArray(body.items) || !Number.isSafeInteger(body.total) || body.total < 0
            || body.page !== Number(filters.page) || body.limit !== Number(filters.limit)) throw new Error('The staff service returned an incomplete page.')

        return { ...body, items: records ? body.items.map(mapRecord) : body.items }
    }

    return {
        listRecords: (filters, signal) => list('/records', filters, signal, true),
        listReturns: (filters, signal) => list('/returns', filters, signal, false),
        async record(id, { snapshot, signal } = {}) {
            if (!uuid.test(id)) throw new Error('Use a valid record link.')

            const body = await read(`/records/${id}${snapshot ? `?snapshot=${encodeURIComponent(snapshot)}` : ''}`, signal)

            if (body.record?.id !== id) throw new Error('The record service returned the wrong booking.')

            return mapRecord(body.record)
        },
        async report(id, signal) {
            if (!uuid.test(id)) throw new Error('Use a valid return link.')

            const body = await read(`/returns/${id}`, signal)

            if (body.report?.id !== id || !Array.isArray(body.report.items) || !body.report.items.length
                || body.report.request_id !== body.record?.id || !['awaiting_inspection', 'inspected'].includes(body.report.status)) throw new Error('The return service returned incomplete report details.')

            if (!Array.isArray(body.record.items) || body.report.items.some((line) => !uuid.test(line.id ?? '')
                || !Number.isSafeInteger(line.qty_reported) || line.qty_reported <= 0
                || !body.record.items.some((item) => item.id === line.request_item_id && item.unit === line.unit)
                || !body.record.activity?.fulfillments.some((item) => item.request_item_id === line.request_item_id && item.is_returnable))) {
                throw new Error('The return report does not match its issued equipment.')
            }

            return { report: body.report, record: mapRecord(body.record) }
        },
    }
}
