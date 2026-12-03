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
    // Shared lifecycle operations; feature owners connect their pages to these guarded adapters.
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
    inspectReturn: Object.freeze({
        rpc: 'inspect_return_request',
        operationKey: 'operationId',
        expectedVersion: 'expectedUpdatedAt',
        recovery: 'retry_same_payload',
        uncertainCode: 'INSPECTION_UNCERTAIN',
    }),
    flagMissing: Object.freeze({
        rpc: 'flag_missing_equipment',
        operationKey: 'operationId',
        expectedVersion: 'expectedUpdatedAt',
        recovery: 'retry_same_payload',
        uncertainCode: 'MISSING_UNCERTAIN',
    }),
    resolveLoss: Object.freeze({
        rpc: 'resolve_missing_equipment_loss',
        operationKey: 'operationId',
        expectedVersion: 'expectedUpdatedAt',
        recovery: 'retry_same_payload',
        uncertainCode: 'LOSS_UNCERTAIN',
    }),
    resolveDamage: Object.freeze({
        rpc: 'resolve_damaged_inventory',
        operationKey: 'operationId',
        expectedVersion: 'expectedUpdatedAt',
        recovery: 'retry_same_payload',
        uncertainCode: 'DAMAGE_RESOLUTION_UNCERTAIN',
    }),
    recordChemicalUsage: Object.freeze({
        rpc: 'record_chemical_usage',
        operationKey: 'operationId',
        expectedVersion: 'expectedUpdatedAt',
        recovery: 'retry_same_payload',
        uncertainCode: 'CHEMICAL_USAGE_UNCERTAIN',
    }),
    correctChemicalUsage: Object.freeze({
        rpc: 'correct_chemical_usage',
        operationKey: 'operationId',
        expectedVersion: 'expectedUpdatedAt',
        recovery: 'retry_same_payload',
        uncertainCode: 'CHEMICAL_USAGE_UNCERTAIN',
    }),
    setRationing: Object.freeze({
        rpc: 'set_inventory_rationing',
        operationKey: 'operationId',
        expectedVersion: 'expectedUpdatedAt',
        recovery: 'retry_same_payload',
        uncertainCode: 'RATIONING_UNCERTAIN',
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
    setStaffDuty: Object.freeze({
        rpc: 'set_staff_duty',
        operationKey: null,
        expectedVersion: null,
        recovery: 'retry_same_desired_state',
        uncertainCode: 'DUTY_UNAVAILABLE',
    }),
});

module.exports = { mutationContracts };
