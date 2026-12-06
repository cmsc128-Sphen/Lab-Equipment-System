const { mutationContracts } = require('../contracts/mutations');

const { executeLifecycle } = require('../contracts/lifecycle');

const { uuidPattern, validTimestamp, isStoredQuantity } = require('../contracts/validation');

const commonFields = ['operationId', 'expectedUpdatedAt', 'items', 'notes'];

function requestResult(data) {
    return typeof data.requestReference === 'string' && ['claimed', 'return_pending', 'closed'].includes(data.bookingStatus);
}

function incidentResult(data, items, loss = false) {
    return requestResult(data) && Array.isArray(data.incidents) && data.incidents.length === items.length
        && new Set(data.incidents.map((line) => line.incidentId)).size === data.incidents.length
        && data.incidents.every((line) => uuidPattern.test(line.incidentId ?? '') && isStoredQuantity(line.unresolvedQuantity)
            && (!loss || items.some((item) => item.missingIncidentId === line.incidentId)));
}

function pickupBooking(request, response) {
    const body = request.body ?? {};

    return executeLifecycle(request, response, {
        contract: mutationContracts.checkoutBooking,
        allowedFields: commonFields,
        args: { p_request_id: request.params.id, p_operation_id: body.operationId, p_expected_updated_at: body.expectedUpdatedAt,
            p_items: body.items, p_notes: body.notes ?? '' },
        identities: { requestId: request.params.id },
        validateResult: (data) => typeof data.reference === 'string' && ['claimed', 'closed'].includes(data.status),
    });
}

function submitReturn(request, response) {
    const body = request.body ?? {};

    return executeLifecycle(request, response, {
        contract: mutationContracts.submitReturn,
        allowedFields: commonFields,
        args: { p_request_id: request.params.id, p_operation_id: body.operationId, p_expected_updated_at: body.expectedUpdatedAt,
            p_items: body.items, p_notes: body.notes ?? '' },
        identities: { requestId: request.params.id },
        validateResult: (data) => uuidPattern.test(data.returnId ?? '') && typeof data.reference === 'string'
            && data.status === 'awaiting_inspection' && validTimestamp(data.returnUpdatedAt),
    });
}

function inspectReturn(request, response) {
    const body = request.body ?? {};

    return executeLifecycle(request, response, {
        contract: mutationContracts.inspectReturn,
        allowedFields: commonFields,
        args: { p_return_id: request.params.id, p_operation_id: body.operationId, p_expected_updated_at: body.expectedUpdatedAt,
            p_items: body.items, p_notes: body.notes ?? '' },
        identities: { returnId: request.params.id },
        validateResult: (data) => requestResult(data) && uuidPattern.test(data.requestId ?? '')
            && uuidPattern.test(data.inspectionId ?? '') && data.status === 'inspected'
            && typeof data.returnReference === 'string' && validTimestamp(data.returnUpdatedAt),
    });
}

function recordReturn(request, response) {
    const body = request.body ?? {};

    return executeLifecycle(request, response, {
        contract: mutationContracts.recordReturn,
        allowedFields: commonFields,
        args: { p_request_id: request.params.id, p_operation_id: body.operationId, p_expected_updated_at: body.expectedUpdatedAt,
            p_items: body.items, p_notes: body.notes ?? '' },
        identities: { requestId: request.params.id },
        validateResult: (data) => requestResult(data) && uuidPattern.test(data.returnId ?? '')
            && uuidPattern.test(data.inspectionId ?? '') && data.status === 'inspected'
            && typeof data.returnReference === 'string' && validTimestamp(data.returnUpdatedAt),
    });
}

function flagMissing(request, response) {
    const body = request.body ?? {};

    return executeLifecycle(request, response, {
        contract: mutationContracts.flagMissing,
        allowedFields: commonFields,
        args: { p_request_id: request.params.id, p_operation_id: body.operationId, p_expected_updated_at: body.expectedUpdatedAt,
            p_items: body.items, p_notes: body.notes ?? '' },
        identities: { requestId: request.params.id },
        validateResult: (data) => incidentResult(data, body.items),
    });
}

function resolveLoss(request, response) {
    const body = request.body ?? {};

    return executeLifecycle(request, response, {
        contract: mutationContracts.resolveLoss,
        allowedFields: ['operationId', 'expectedUpdatedAt', 'items', 'reason'],
        args: { p_request_id: request.params.id, p_operation_id: body.operationId, p_expected_updated_at: body.expectedUpdatedAt,
            p_items: body.items, p_reason: body.reason },
        identities: { requestId: request.params.id },
        validateResult: (data) => incidentResult(data, body.items, true),
    });
}

function recordChemicalUsage(request, response) {
    const body = request.body ?? {};

    return executeLifecycle(request, response, {
        contract: mutationContracts.recordChemicalUsage,
        allowedFields: commonFields,
        args: { p_request_id: request.params.id, p_operation_id: body.operationId, p_expected_updated_at: body.expectedUpdatedAt,
            p_items: body.items, p_notes: body.notes ?? '' },
        identities: { requestId: request.params.id },
        validateResult: (data) => requestResult(data) && Array.isArray(data.usages),
    });
}

function correctChemicalUsage(request, response) {
    const body = request.body ?? {};

    return executeLifecycle(request, response, {
        contract: mutationContracts.correctChemicalUsage,
        allowedFields: ['operationId', 'expectedUpdatedAt', 'used', 'discarded', 'reason'],
        args: { p_request_id: request.params.id, p_usage_id: request.params.usageId, p_operation_id: body.operationId,
            p_expected_updated_at: body.expectedUpdatedAt, p_used: body.used, p_discarded: body.discarded, p_reason: body.reason },
        identities: { requestId: request.params.id, usageId: request.params.usageId },
        validateResult: (data) => requestResult(data) && uuidPattern.test(data.revisionId ?? '') && validTimestamp(data.usageUpdatedAt),
    });
}

module.exports = { pickupBooking, submitReturn, inspectReturn, recordReturn, flagMissing, resolveLoss, recordChemicalUsage, correctChemicalUsage };
