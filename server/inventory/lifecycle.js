const { mutationContracts } = require('../contracts/mutations');

const { executeLifecycle } = require('../contracts/lifecycle');

const { validTimestamp, isStoredQuantity } = require('../contracts/validation');

function resolveDamage(request, response) {
    const body = request.body ?? {};

    return executeLifecycle(request, response, {
        contract: mutationContracts.resolveDamage,
        allowedFields: ['operationId', 'expectedUpdatedAt', 'expectedItemUpdatedAt', 'action', 'quantity', 'reason'],
        args: { p_item_id: request.params.id, p_incident_id: request.params.incidentId, p_operation_id: body.operationId,
            p_expected_updated_at: body.expectedUpdatedAt, p_expected_item_updated_at: body.expectedItemUpdatedAt,
            p_action: body.action, p_quantity: body.quantity, p_reason: body.reason },
        identities: { itemId: request.params.id, incidentId: request.params.incidentId },
        validateResult: (data) => ['repair', 'dispose'].includes(data.action) && data.action === body.action
            && isStoredQuantity(data.quantity, { allowZero: false }) && data.quantity === body.quantity
            && isStoredQuantity(data.unresolvedQuantity) && validTimestamp(data.incidentUpdatedAt),
    });
}

function setRationing(request, response) {
    const body = request.body ?? {};

    return executeLifecycle(request, response, {
        contract: mutationContracts.setRationing,
        allowedFields: ['operationId', 'expectedUpdatedAt', 'isRationed', 'rationLimit', 'rationNote', 'reason'],
        args: { p_item_id: request.params.id, p_operation_id: body.operationId, p_expected_updated_at: body.expectedUpdatedAt,
            p_is_rationed: body.isRationed, p_ration_limit: body.rationLimit, p_ration_note: body.rationNote, p_reason: body.reason },
        identities: { itemId: request.params.id },
        validateResult: (data) => typeof data.policy?.isRationed === 'boolean' && data.policy.isRationed === body.isRationed
            && data.policy.rationLimit === body.rationLimit && typeof data.policy.rationNote === 'string',
    });
}

module.exports = { resolveDamage, setRationing };
