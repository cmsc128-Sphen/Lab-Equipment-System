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

function validPickup(requestId, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false

    const { operationId, expectedUpdatedAt, items, notes = '' } = body

    if (typeof requestId !== 'string' || !uuidPattern.test(requestId)
        || typeof operationId !== 'string' || !uuidPattern.test(operationId)
        || !validTimestamp(expectedUpdatedAt)
        || typeof notes !== 'string' || notes.length > 2000
        || !Array.isArray(items) || items.length < 1 || items.length > 100) return false

    const ids = new Set()

    return Object.keys(body).every((key) => ['operationId', 'expectedUpdatedAt', 'items', 'notes'].includes(key))
        && items.every((line) => {
            if (!line || typeof line.requestItemId !== 'string' || !uuidPattern.test(line.requestItemId)
                || !isStoredQuantity(line.quantity, { allowZero: true })) return false

            if (ids.has(line.requestItemId.toLowerCase())) return false

            ids.add(line.requestItemId.toLowerCase())
            return Object.keys(line).every((key) => ['requestItemId', 'quantity'].includes(key))
        })
}

function validCancellation(requestId, body, { staff }) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false;

    const allowedKeys = staff ? ['expectedUpdatedAt', 'reason', 'action'] : ['expectedUpdatedAt', 'reason'];

    return typeof requestId === 'string' && uuidPattern.test(requestId)
        && Object.keys(body).every((key) => allowedKeys.includes(key))
        && validTimestamp(body.expectedUpdatedAt)
        && ((!staff && body.reason === undefined) || (typeof body.reason === 'string' && body.reason.length <= 2000))
        && (!staff || ['cancel', 'expire'].includes(body.action));
}

module.exports = { validSubmission, validRevision, validDecision, validPickup, validCancellation };
