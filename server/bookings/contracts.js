const decisionErrors = {
    RATION_LIMIT_EXCEEDED: [409, 'An item exceeds its current per-request limit. Refresh inventory and review the quantity.'],
    BOOKING_FORBIDDEN: [403, 'Your account cannot review bookings.'],
    BOOKING_NOT_FOUND: [404, 'This booking no longer exists.'],
    BOOKING_CONFLICT: [409, 'This booking has changed. Refresh bookings before reviewing it again.'],
    BOOKING_STOCK_CHANGED: [409, 'Stock has changed or an item is inactive. Refresh bookings and check allocations.'],
    BOOKING_INVALID: [400, 'Check the decision and item quantities.'],
    BOOKING_REASON_REQUIRED: [400, 'Enter a reason for disapproval.'],
    BOOKING_ALLOCATION_REQUIRED: [400, 'Allocate at least one item before approving.'],
    RATION_LIMIT_EXCEEDED: [409, 'An allocation exceeds the item ration limit. Refresh and revalidate it.'],
    RATION_POLICY_CHANGED: [409, 'The ration policy changed. Refresh and revalidate this pending request.'],
};

const submissionErrors = {
    RATION_LIMIT_EXCEEDED: [409, 'An item exceeds its current per-request limit. Refresh inventory and review the quantity.'],
    BOOKING_FORBIDDEN: [403, 'Only active student accounts can submit booking requests.'],
    BOOKING_INVALID: [400, 'The request could not be read. Reload the page and try again.'],
    BOOKING_DETAILS_INVALID: [400, 'Enter a subject and purpose.'],
    BOOKING_DATES_INVALID: [400, 'Choose a borrowing date from today onward and a return date on or after it.'],
    BOOKING_ITEMS_INVALID: [400, 'Check your items: each needs a valid quantity and may only appear once.'],
    BOOKING_ITEM_UNAVAILABLE: [409, 'An item is no longer available. Reload the page to update your request.'],
    BOOKING_STOCK_EXCEEDED: [409, 'An item no longer has enough stock. Reload the page and lower the quantity.'],
    RATION_LIMIT_EXCEEDED: [409, 'This quantity exceeds the item ration limit. Lower the quantity and try again.'],
    RATION_POLICY_CHANGED: [409, 'The ration policy changed. Refresh the item and revalidate this pending request.'],
    BOOKING_SUBMISSION_CONFLICT: [409, 'This submission key was already used for a different request. Keep the same key for an unchanged retry; use a new key for a new draft.'],
};

const revisionErrors = {
    RATION_LIMIT_EXCEEDED: [409, 'An item exceeds its current per-request limit. Refresh inventory and review the quantity.'],
    BOOKING_FORBIDDEN: [403, 'Only active student accounts can change booking requests.'],
    BOOKING_INVALID: [400, 'The changes could not be read. Reload the page and try again.'],
    BOOKING_DETAILS_INVALID: submissionErrors.BOOKING_DETAILS_INVALID,
    BOOKING_DATES_INVALID: submissionErrors.BOOKING_DATES_INVALID,
    BOOKING_ITEMS_INVALID: submissionErrors.BOOKING_ITEMS_INVALID,
    BOOKING_ITEM_UNAVAILABLE: submissionErrors.BOOKING_ITEM_UNAVAILABLE,
    BOOKING_STOCK_EXCEEDED: submissionErrors.BOOKING_STOCK_EXCEEDED,
    RATION_LIMIT_EXCEEDED: submissionErrors.RATION_LIMIT_EXCEEDED,
    RATION_POLICY_CHANGED: submissionErrors.RATION_POLICY_CHANGED,
    BOOKING_NOT_FOUND: [404, 'Request not found.'],
    BOOKING_NOT_EDITABLE: [409, 'Lab staff have already reviewed this request, so it can no longer be changed. Your changes were not saved.'],
    BOOKING_EDIT_STALE: [409, 'This request changed after you opened it. Review the saved details, then save your changes again.'],
    BOOKING_EDIT_CONFLICT: [409, "These changes don't match the save already in progress. Reload the request, then make your changes again."],
};

const cancellationErrors = {
    BOOKING_FORBIDDEN: [403, 'Your account cannot cancel this request.'],
    BOOKING_INVALID: [400, 'The cancellation could not be read. Refresh and try again.'],
    BOOKING_NOT_FOUND: [404, 'Request not found.'],
    BOOKING_NOT_CANCELLABLE: [409, 'This request can no longer be cancelled. Refresh to see its current status.'],
    BOOKING_CONFLICT: [409, 'This request changed after you opened it. Refresh, then try again.'],
    BOOKING_REASON_REQUIRED: [400, 'Enter a reason before cancelling this booking.'],
    BOOKING_PICKUP_NOT_DUE: [409, 'This booking can be expired only after its pickup date has passed.'],
    BOOKING_STOCK_INCONSISTENT: [409, "Stock records for this booking don't match. Nothing was released. Ask an admin to check the item balances."],
};

const submissionStatuses = {
    pending: 'Pending', approved: 'Approved', ready: 'Ready for pickup', denied: 'Disapproved',
    cancelled: 'Cancelled', claimed: 'Claimed', return_pending: 'Return pending', closed: 'Closed',
};


module.exports = { decisionErrors, submissionErrors, revisionErrors, cancellationErrors, submissionStatuses };
