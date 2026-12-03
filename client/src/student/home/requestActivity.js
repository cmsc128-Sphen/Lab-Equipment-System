import { manilaToday } from '../booking/booking.js'

export function itemActivity(request, item) {
    const fulfillment = request.activity?.fulfillments.find((line) => line.request_item_id === item.id)

    const usage = request.activity?.chemicalUsages.find((line) => line.request_item_id === item.id)?.revision

    return { fulfillment, usage }
}

export function activityStatus(request, today = manilaToday()) {
    const balances = request.activity?.fulfillments ?? []

    if (balances.some((line) => line.is_returnable && line.qty_outstanding > 0) && request.returnDate < today) {
        return { key: 'overdue', label: 'Overdue' }
    }

    if (request.statusKey === 'return_pending') return { key: 'return_pending', label: 'Awaiting inspection' }

    if (request.statusKey === 'closed') {
        const returned = balances.some((line) => line.is_returnable && line.qty_issued > 0)
            && balances.every((line) => line.qty_outstanding === 0 && line.qty_loss_resolved === 0)

        return { key: 'closed', label: returned ? 'Returned' : 'Completed' }
    }

    return { key: request.statusKey, label: request.status }
}

export function quantityLabel(amount, unit) {
    const quantity = amount / 100

    return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(quantity)} ${unit === 'pcs' && quantity === 1 ? 'pc' : unit}`
}

export function activityDate(value) {
    if (!value) return 'Not recorded'

    const date = new Date(value)

    if (!Number.isFinite(date.getTime())) return 'Not recorded'

    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

export function checkoutDate(request) {
    return request.activity?.fulfillments.find((line) => line.qty_issued > 0)?.issued_at ?? null
}

export function returnSummary(request) {
    if (request.statusKey === 'pending') return ['Awaiting review']

    if (['approved', 'ready'].includes(request.statusKey)) return [request.statusKey === 'ready' ? 'Ready for pickup' : 'Not yet collected']

    if (['denied', 'cancelled'].includes(request.statusKey)) return ['Not issued']

    const lines = request.activity?.fulfillments ?? []

    if (!lines.length) return ['Checkout details unavailable']

    const summaries = request.items.flatMap((item) => {
        const { fulfillment, usage } = itemActivity(request, item)

        if (!fulfillment || fulfillment.qty_issued === 0) return []

        if (!fulfillment.is_returnable) {
            return item.type === 'chemical' ? [`${item.name}: ${usage ? 'usage recorded' : 'usage pending'}`] : []
        }

        if (fulfillment.qty_outstanding > 0) return [`${item.name}: ${quantityLabel(fulfillment.qty_outstanding, item.unit)} outstanding`]

        return [`${item.name}: ${fulfillment.qty_loss_resolved > 0 ? 'loss resolved' : 'returned'}`]
    })

    if (lines.some((line) => line.qty_returned_good + line.qty_returned_damaged > 0 && line.qty_outstanding > 0)) {
        summaries.unshift('Partially returned')
    }

    return summaries.length ? summaries : ['No returnable equipment']
}
