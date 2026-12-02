// Existing public contracts, including their different recovery guarantees.
// This registry describes operations; it does not dispatch them or authorize callers.
const mutationContracts = Object.freeze({
    submitBooking: Object.freeze({
        rpc: 'submit_booking',
        operationKey: 'submissionKey',
        expectedVersion: null,
        recovery: 'retry_same_payload',
        uncertainCode: 'SUBMISSION_UNAVAILABLE',
    }),
    // Database RPCs available after the S4-09 migration; HTTP adapters belong to the feature cards.
    checkoutBooking: Object.freeze({
        rpc: 'checkout_booking',
        operationKey: 'operationId',
        expectedVersion: 'expectedUpdatedAt',
        recovery: 'retry_same_payload',
        uncertainCode: 'PICKUP_UNCERTAIN',
    }),
    submitReturn: Object.freeze({
        rpc: 'submit_return_request',
        operationKey: 'operationId',
        expectedVersion: 'expectedUpdatedAt',
        recovery: 'retry_same_payload',
        uncertainCode: 'RETURN_UNCERTAIN',
    }),
    reviseBooking: Object.freeze({
        rpc: 'revise_booking',
        operationKey: 'operationId',
        expectedVersion: 'expectedUpdatedAt',
        recovery: 'retry_same_payload',
        uncertainCode: 'REVISION_UNAVAILABLE',
    }),
    reviewBooking: Object.freeze({
        rpc: 'review_booking',
        operationKey: null,
        expectedVersion: 'updatedAt',
        recovery: 'refresh_before_retry',
        uncertainCode: 'DECISION_UNAVAILABLE',
    }),
    cancelBooking: Object.freeze({
        rpc: 'cancel_booking',
        operationKey: null,
        expectedVersion: 'expectedUpdatedAt',
        recovery: 'refresh_before_retry',
        uncertainCode: 'CANCEL_UNAVAILABLE',
    }),
    adjustStock: Object.freeze({
        rpc: 'adjust_inventory_stock',
        operationKey: 'operationId',
        expectedVersion: 'expectedUpdatedAt',
        recovery: 'retry_same_payload',
        uncertainCode: 'ADJUST_UNCERTAIN',
    }),
    createItem: Object.freeze({
        rpc: 'create_inventory_item',
        operationKey: null,
        expectedVersion: null,
        recovery: 'lookup_item_code',
        uncertainCode: 'CREATE_FAILED',
    }),
    updateItemDetails: Object.freeze({
        rpc: 'update_inventory_item_details',
        operationKey: 'operationId',
        expectedVersion: 'expectedUpdatedAt',
        recovery: 'retry_same_payload',
        uncertainCode: 'EDIT_UNCERTAIN',
    }),
    setStaffDuty: Object.freeze({
        rpc: 'set_staff_duty',
        operationKey: null,
        expectedVersion: null,
        recovery: 'retry_same_desired_state',
        uncertainCode: 'DUTY_UNAVAILABLE',
    }),
});

module.exports = { mutationContracts };
