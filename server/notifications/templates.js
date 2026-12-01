const { getPickupInstructions } = require('../pickup');

const { emailAppUrl } = require('./config');

function buildBookingEmail(payload, appUrl = 'http://localhost:5173', pickupInstructions = getPickupInstructions()) {
    const descriptions = {
        'booking.submitted': ['New booking request', 'A student submitted a booking for staff review.'],
        'booking.approved': ['Booking approved', 'Your booking has been approved. Wait for a ready-for-pickup notification before collecting items.'],
        'booking.denied': ['Booking disapproved', 'Your booking has been disapproved.'],
        'booking.ready': ['Booking ready for pickup', 'Your booking is ready for pickup from the laboratory.'],
    };

    const description = descriptions[payload?.eventType];

    const booking = payload?.request;

    const isDecision = ['booking.approved', 'booking.denied'].includes(payload?.eventType);

    const isStaffAlert = payload?.eventType === 'booking.submitted';

    const isReady = payload?.eventType === 'booking.ready';

    if (payload?.schemaVersion !== 1 || !description || !booking?.reference || !Array.isArray(booking.items)) {
        throw new Error('NOTIFICATION_PAYLOAD_INVALID');
    }

    if ((isDecision || isReady || isStaffAlert) && (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(booking.id)
        || (payload.eventType === 'booking.denied' && !booking.denialReason?.trim()))) {
        throw new Error('NOTIFICATION_PAYLOAD_INVALID');
    }

    const details = [
        description[1],
        '',
        `Reference: ${booking.reference}`,
        `Course: ${booking.subject || '—'}`,
        `Purpose: ${booking.purpose || '—'}`,
        `Pickup date: ${booking.pickupDate || '—'}`,
        `Expected return: ${booking.returnDate || '—'}`,
        '',
        isReady ? 'Prepared allocations:' : payload.eventType === 'booking.approved' ? 'Approved allocations:' : isDecision ? 'Requested items:' : 'Items:',
    ];

    for (const item of booking.items) {
        const showRequested = ['booking.submitted', 'booking.denied'].includes(payload.eventType);

        const quantity = showRequested ? item.requested : item.approved;

        if (!Number.isSafeInteger(quantity) || quantity < 0 || !Number.isSafeInteger(item.quantityScale) || item.quantityScale <= 0) {
            throw new Error('NOTIFICATION_PAYLOAD_INVALID');
        }

        details.push(`- ${item.name}: ${quantity / item.quantityScale} ${item.unit}`);
    }

    if (booking.staffNotes) {
        details.push('', `Staff notes: ${booking.staffNotes}`);
    }

    if (payload.eventType === 'booking.denied' && booking.denialReason) {
        details.push('', `Reason: ${booking.denialReason}`);
    }

    if (isReady) {
        const instructions = getPickupInstructions({ PICKUP_INSTRUCTIONS: pickupInstructions });

        details.push('', 'Collection instructions:', instructions);
    }

    if (isDecision || isReady || isStaffAlert) {
        const origin = emailAppUrl({ EMAIL_APP_URL: appUrl });

        const destination = isStaffAlert ? `/inventory/admin?request=${booking.id}` : `/student/requests/${booking.id}`;

        const link = new URL(destination, origin);

        details.push('', `${isStaffAlert ? 'Review booking' : 'View your request'}: ${link.href}`,
            isStaffAlert ? 'Sign in with an authorized staff account to review this request.' : 'Sign in with the account that submitted this request.');
    }

    details.push('', 'Lab Equipment System');

    return {
        subject: `${description[0]} — ${String(booking.reference).replace(/[\r\n]/g, ' ')}`,
        text: details.join('\n'),
    };
}

module.exports = { buildBookingEmail };
