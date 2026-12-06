const { uuidPattern, validTimestamp, isStoredQuantity } = require('./validation');

const { sendSubmissionLimit } = require('./submissionLimits');

const errors = {
    LIFECYCLE_FORBIDDEN: [403, 'Your account cannot perform this operation.'],
    LIFECYCLE_NOT_FOUND: [404, 'This record is unavailable.'],
    LIFECYCLE_INVALID: [400, 'Check the quantities, notes and operation details.'],
    LIFECYCLE_QUANTITY: [409, 'The quantities no longer match the allocation or outstanding balance. Refresh and review them.'],
    LIFECYCLE_STALE: [409, 'This record changed. Refresh and review the saved details.'],
    LIFECYCLE_STATE: [409, 'This operation is no longer available in the saved state.'],
    LIFECYCLE_OPERATION_CONFLICT: [409, 'This operation key belongs to different details. Reconcile the original operation first.'],
    RATION_LIMIT_EXCEEDED: [409, 'An item exceeds its current per-request limit. Refresh inventory and review the quantity.'],
};

// Shared transport for guarded lifecycle commands. Domain controllers supply explicit argument maps.
async function executeLifecycle(request, response, { contract, allowedFields, args, identities, validateResult }) {
    const body = request.body;

    if (!body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).some((field) => !allowedFields.includes(field))
        || allowedFields.some((field) => field !== 'notes' && !Object.hasOwn(body, field))
        || !uuidPattern.test(body.operationId ?? '') || !validTimestamp(body.expectedUpdatedAt)
        || Object.values(request.params).some((value) => !uuidPattern.test(value))
        || ['notes', 'reason'].some((field) => body[field] !== undefined && (typeof body[field] !== 'string' || body[field].length > 2000))
        || (body.reason !== undefined && (typeof body.reason !== 'string' || !body.reason.trim()))
        || (body.items !== undefined && (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 100))
        || (body.expectedItemUpdatedAt !== undefined && !validTimestamp(body.expectedItemUpdatedAt))
        || (body.action !== undefined && !['repair', 'dispose'].includes(body.action))
        || (body.quantity !== undefined && !isStoredQuantity(body.quantity, { allowZero: false }))
        || ['used', 'discarded'].some((field) => body[field] !== undefined && !isStoredQuantity(body[field]))
        || (body.isRationed !== undefined && typeof body.isRationed !== 'boolean')
        || (body.rationLimit !== undefined && body.rationLimit !== null && !isStoredQuantity(body.rationLimit, { allowZero: false }))
        || (body.rationNote !== undefined && (typeof body.rationNote !== 'string' || body.rationNote.length > 1000))) {
        return response.status(400).json({ error: { code: 'LIFECYCLE_INVALID', message: errors.LIFECYCLE_INVALID[1] } });
    }

    // INFO before the user-scoped RPC; its static name identifies the workflow without personal data.
    console.log(`[INFO] lifecycle.started rpc=${contract.rpc}`);

    try {
        const { data, error } = await request.auth.supabase.rpc(contract.rpc, args).abortSignal(AbortSignal.timeout(15000));

        if (error) {
            if (sendSubmissionLimit(response, error)) return;

            if (Object.hasOwn(errors, error.message)) {
                const [status, message] = errors[error.message];

                // WARN for an authoritative guard rejection; no database details are exposed.
                console.warn(`[WARN] lifecycle.rejected rpc=${contract.rpc} code=${error.message} nextAction=review_saved_state`);

                return response.status(status).json({ error: { code: error.message, message } });
            }

            throw new Error('Unconfirmed lifecycle result');
        }

        if (!data || typeof data.replayed !== 'boolean' || !validTimestamp(data.updatedAt)
            || typeof data.operationId !== 'string' || data.operationId.toLowerCase() !== body.operationId.toLowerCase()
            || Object.entries(identities).some(([field, value]) => typeof data[field] !== 'string' || data[field].toLowerCase() !== value.toLowerCase())
            || !validateResult(data)) {
            throw new Error('Invalid lifecycle receipt');
        }

        // INFO only after a valid committed receipt; replay does not imply a new mutation.
        console.log(`[INFO] lifecycle.completed rpc=${contract.rpc} replayed=${data.replayed}`);

        return response.json({ ok: true, result: data });
    } catch {
        // ERROR when the save outcome is unknown; keep the same operation key for recovery.
        console.error(`[ERROR] lifecycle.unconfirmed rpc=${contract.rpc} nextAction=retry_same_operation`);

        return response.status(503).json({
            error: { code: contract.uncertainCode, message: 'Unable to confirm the saved result. Keep these details and retry the same operation.' },
        });
    }
}

module.exports = { executeLifecycle };
