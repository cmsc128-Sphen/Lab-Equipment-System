function buildBookingEmail(payload) {
    const descriptions = {
        'booking.submitted': ['New booking request', 'A student submitted a booking for staff review.'],
        'booking.approved': ['Booking approved', 'Your booking has been approved. Wait for a ready-for-pickup notification before collecting items.'],
        'booking.denied': ['Booking disapproved', 'Your booking has been disapproved.'],
        'booking.ready': ['Booking ready for pickup', 'Your booking is ready for pickup from the laboratory.'],
    };

    const description = descriptions[payload?.eventType];

    const booking = payload?.request;

    if (payload?.schemaVersion !== 1 || !description || !booking?.reference || !Array.isArray(booking.items)) {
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
        'Items:',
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

    details.push('', 'Lab Equipment System');

    return {
        subject: `${description[0]} — ${String(booking.reference).replace(/[\r\n]/g, ' ')}`,
        text: details.join('\n'),
    };
}


module.exports = { buildBookingEmail };
