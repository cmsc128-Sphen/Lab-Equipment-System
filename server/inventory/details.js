const { mutationContracts } = require('../contracts/mutations');

const { uuidPattern, validTimestamp } = require('../contracts/validation');

async function editItemDetails(request, response) {
    const { id } = request.params;
    const body = request.body ?? {};
    const editable = ['name', 'specification', 'location', 'lowStockThreshold', 'tags', 'rationed', 'rationLimit',
        'rationExplanation', 'reason', 'operationId', 'expectedUpdatedAt'];

    if (typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !editable.includes(key))) {
        return response.status(400).json({
            error: {
                code: 'FIELD_NOT_EDITABLE',
                message: 'Only name, specification, location, tags and low-stock threshold can be edited here. Use Adjust stock for quantities.',
            },
        });
    }

    const { name, specification, location, lowStockThreshold, tags, rationed, rationLimit,
        rationExplanation, reason, operationId, expectedUpdatedAt } = body;
    const stringOrAbsent = (value, max) => value === undefined || (typeof value === 'string' && value.trim().length <= max);
    const hasEditableField = name !== undefined || specification !== undefined || location !== undefined
        || lowStockThreshold !== undefined || tags !== undefined || rationed !== undefined
        || rationLimit !== undefined || rationExplanation !== undefined;
    const valid = uuidPattern.test(id) && typeof operationId === 'string' && uuidPattern.test(operationId)
        && validTimestamp(expectedUpdatedAt) && hasEditableField
        && (name === undefined || (typeof name === 'string' && name.trim().length >= 1 && name.trim().length <= 200))
        && stringOrAbsent(specification, 1000) && stringOrAbsent(location, 200)
        && (lowStockThreshold === undefined || (Number.isSafeInteger(lowStockThreshold) && lowStockThreshold >= 0))
        && (tags === undefined || (Array.isArray(tags) && tags.length <= 20
            && tags.every((tag) => typeof tag === 'string' && tag.trim().length > 0)))
        && (rationed === undefined || typeof rationed === 'boolean')
        && (rationLimit === undefined || rationLimit === null
            || (Number.isSafeInteger(rationLimit) && rationLimit >= 1))
        && (rationExplanation === undefined || (typeof rationExplanation === 'string'
            && rationExplanation.trim().length <= 1000))
        && (reason === undefined || (typeof reason === 'string' && reason.length <= 2000));

    if (!valid) {
        return response.status(400).json({
            error: { code: 'INVALID_EDIT', message: 'Check the item details, saved version and operation key.' },
        });
    }

    // INFO marks a validated request without logging private form values.
    console.log('[INFO] admin_inventory.edit_started');

    try {
        const { data, error } = await request.auth.supabase.rpc(mutationContracts.updateItemDetails.rpc, {
            p_item_id: id,
            p_expected_updated_at: expectedUpdatedAt,
            p_name: name === undefined ? null : name.trim(),
            p_specification: specification === undefined ? null : specification.trim(),
            p_location: location === undefined ? null : location.trim(),
            p_low_stock_threshold: lowStockThreshold ?? null,
            p_tags: tags === undefined ? null : tags.map((tag) => tag.trim()),
            p_rationed: rationed === undefined ? null : rationed,
            p_ration_limit: rationLimit === undefined ? null : rationLimit,
            p_ration_explanation: rationExplanation === undefined ? null : rationExplanation.trim(),
            p_reason: typeof reason === 'string' && reason.trim() ? reason.trim() : null,
            p_operation_id: operationId,
        }).abortSignal(AbortSignal.timeout(15000));

        if (error) {
            const message = error.message ?? '';

            if (message.startsWith('ITEM_EDIT_CONFLICT:')) {
                let currentItem;

                try {
                    currentItem = JSON.parse(message.slice('ITEM_EDIT_CONFLICT:'.length));
                } catch {
                    throw error;
                }

                return response.status(409).json({
                    error: {
                        code: 'ITEM_CONFLICT',
                        message: 'This item changed while you were editing. Review the current details before confirming.',
                        currentItem,
                    },
                });
            }

            const knownErrors = {
                ITEM_EDIT_FORBIDDEN: [403, 'FORBIDDEN', 'Your account cannot edit inventory items.'],
                ITEM_EDIT_NOT_FOUND: [404, 'ITEM_NOT_FOUND', 'This inventory item no longer exists.'],
                ITEM_EDIT_INVALID: [400, 'INVALID_EDIT', 'Check the item details, saved version and operation key.'],
                ITEM_EDIT_NO_CHANGES: [400, 'NO_CHANGES', 'No details were changed.'],
                WHOLE_PIECES_ONLY: [400, 'WHOLE_PIECES_ONLY', 'Use whole pieces for the low-stock threshold.'],
                RATION_LIMIT_INVALID: [400, 'RATION_LIMIT_INVALID', 'Use whole pieces for a piece limit and a positive cap.'],
                RATION_NOTE_REQUIRED: [400, 'RATION_NOTE_REQUIRED', 'Provide a student-visible explanation for rationed items.'],
                RATION_LIMIT_EXCEEDED: [409, 'RATION_LIMIT_EXCEEDED', 'The ration limit conflicts with this request.'],
                RATION_POLICY_CHANGED: [409, 'RATION_POLICY_CHANGED', 'The ration policy changed. Refresh and revalidate pending requests.'],
                OPERATION_ID_REUSED: [409, 'OPERATION_ID_REUSED', 'This operation key belongs to another change. Reconcile it before continuing.'],
            };

            if (knownErrors[message]) {
                const [status, code, description] = knownErrors[message];
                return response.status(status).json({ error: { code, message: description } });
            }

            throw error;
        }

        if (data?.itemId !== id || data.operationId !== operationId || !validTimestamp(data.updatedAt) || typeof data.replayed !== 'boolean') {
            throw new Error('Edit result unavailable');
        }

        // INFO is emitted only after validating the database's operation receipt.
        console.log(`[INFO] admin_inventory.edit_completed replayed=${data.replayed}`);

        return response.json({ ok: true, result: data });
    } catch {
        // ERROR keeps provider details private and identifies the safe recovery action.
        console.error('[ERROR] admin_inventory.edit_failed nextAction=retry_same_operation');

        return response.status(503).json({
            error: { code: 'EDIT_UNCERTAIN', message: 'Unable to confirm the edit. Retry this same change safely.' },
        });
    }
}

module.exports = { editItemDetails };
