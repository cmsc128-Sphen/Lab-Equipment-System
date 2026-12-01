const { uuidPattern, validCalendarDate, isStoredQuantity, validTimestamp } = require('../contracts/validation');

// Shape checks only; the database function owns the authoritative rules.
function validBookingContent(body) {
    const { subject, purpose, borrowDate, returnDate, items } = body || {};

    return typeof subject === 'string' && subject.length <= 200
        && typeof purpose === 'string' && purpose.length <= 2000
        && validCalendarDate(borrowDate) && validCalendarDate(returnDate)
        && Array.isArray(items) && items.length >= 1 && items.length <= 100
        && items.every((item) => item && typeof item.inventoryId === 'string' && uuidPattern.test(item.inventoryId)
            && isStoredQuantity(item.quantity, { allowZero: false }));
}

function validSubmission(body) {
    const { submissionKey } = body || {};

    return typeof submissionKey === 'string' && uuidPattern.test(submissionKey) && validBookingContent(body);
}

function validRevision(requestId, body) {
    const { operationId, expectedUpdatedAt } = body || {};

    return typeof requestId === 'string' && uuidPattern.test(requestId)
        && typeof operationId === 'string' && uuidPattern.test(operationId)
        && validTimestamp(expectedUpdatedAt) && validBookingContent(body);
}


function validDecision(requestId, body) {
    const { action, updatedAt, allocations, staffNotes = '', denialReason = '' } = body || {};

    const validAllocations = Array.isArray(allocations) && allocations.length <= 1000
        && allocations.every((line) => line && uuidPattern.test(line.id) && isStoredQuantity(line.quantity));

    return uuidPattern.test(requestId) && ['approved', 'denied', 'ready'].includes(action)
        && validTimestamp(updatedAt)
        && typeof staffNotes === 'string' && staffNotes.length <= 2000
        && typeof denialReason === 'string' && denialReason.length <= 2000
        && (action !== 'approved' || validAllocations);
}

module.exports = { validSubmission, validRevision, validDecision };
