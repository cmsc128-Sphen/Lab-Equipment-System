const { parseNewItem, validAdjustment } = require('./validation');

const { mutationContracts } = require('../contracts/mutations');

async function adjustStock(request, response) {
    const { id } = request.params;
    const { adjustmentType, quantity, expectedUpdatedAt, reason, operationId } = request.body ?? {};

    if (!validAdjustment(id, request.body)) {
        return response.status(400).json({
            error: { code: 'INVALID_ADJUSTMENT', message: 'Provide a valid adjustment type, positive quantity, and reason.' },
        });
    }

    // INFO before the user-scoped RPC; no free-form reason or identity is logged.
    console.log(`[INFO] admin_inventory.adjust_started action=${adjustmentType}`);

    try {
        const { data, error } = await request.auth.supabase.rpc(mutationContracts.adjustStock.rpc, {
            p_item_id: id,
            p_adjustment_type: adjustmentType,
            p_quantity: quantity,
            p_expected_updated_at: expectedUpdatedAt ?? null,
            p_reason: reason.trim(),
            p_operation_id: operationId,
        }).abortSignal(AbortSignal.timeout(15000));

        if (error) {
            const message = error.message ?? '';

            if (message.startsWith('STOCK_CONFLICT:')) {
                const currentStock = JSON.parse(message.slice('STOCK_CONFLICT:'.length));
                return response.status(409).json({
                    error: {
                        code: 'STOCK_CONFLICT',
                        message: 'Stock changed while you were editing. Review the current balance before confirming.',
                        currentStock,
                    },
                });
            }

            if (message === 'EXCESSIVE_REMOVAL' || message.startsWith('EXCESSIVE_REMOVAL:')) {
                return response.status(400).json({
                    error: {
                        code: 'EXCESSIVE_REMOVAL',
                        message: 'Cannot remove more than available stock.',
                    },
                });
            }

            const knownErrors = {
                STOCK_FORBIDDEN: [403, 'Your account cannot adjust inventory.'],
                STOCK_NOT_FOUND: [404, 'This inventory item no longer exists.'],
                STOCK_INACTIVE: [409, 'This item is retired. Refresh inventory before making changes.'],
                STOCK_INVALID: [400, 'Check the adjustment quantity, reason and saved version.'],
                OPERATION_ID_REUSED: [409, 'This operation key belongs to another change. Reconcile it before continuing.'],
            };

            if (knownErrors[message]) {
                const [status, description] = knownErrors[message];

                return response.status(status).json({ error: { code: message, message: description } });
            }

            if (message.includes('WHOLE_PIECES_ONLY')) {
                return response.status(400).json({
                    error: {
                        code: 'WHOLE_PIECES_ONLY',
                        message: 'Whole pieces only.',
                    },
                });
            }

            throw error;
        }

        if (data?.itemId !== id || typeof data.updatedAt !== 'string' || typeof data.replayed !== 'boolean') {
            throw new Error('Adjustment result unavailable');
        }

        // INFO after durable confirmation; replayed distinguishes a recovered response from a new movement.
        console.log(`[INFO] admin_inventory.adjust_completed replayed=${data.replayed}`);

        return response.json({ ok: true, result: data });
    } catch {
        // ERROR for an unknown outcome; retry only the same persisted operation key.
        console.error('[ERROR] admin_inventory.adjust_failed nextAction=retry_same_operation');

        return response.status(503).json({
            error: { code: 'ADJUST_UNCERTAIN', message: 'Unable to confirm the adjustment. Retry this same change safely.' },
        });
    }
}

async function createItem(request, response) {
    const parsed = parseNewItem(request.body);

    if (parsed.error) {
        return response.status(400).json({ error: parsed.error });
    }

    const {
        trimmedCode,
        trimmedName,
        trimmedLocation,
        trimmedSpec,
        trimmedReason,
        type,
        categoryId,
        unit,
        returnPolicy,
        initialStock,
        lowStockThreshold,
    } = parsed.value;

    // INFO when a validated create attempt reaches the database; no user content is logged.
    console.log('[INFO] admin_inventory.create_started');

    try {
        const { data, error } = await request.auth.supabase.rpc(mutationContracts.createItem.rpc, {
            p_code: trimmedCode,
            p_name: trimmedName,
            p_specification: trimmedSpec,
            p_type: type,
            p_category_id: categoryId.trim(),
            p_unit: unit,
            p_return_policy: returnPolicy,
            p_location: trimmedLocation,
            p_initial_stock: initialStock,
            p_low_stock_threshold: lowStockThreshold,
            p_reason: trimmedReason || 'Initial inventory entry',
        }).abortSignal(AbortSignal.timeout(15000));

        if (error) {
            const message = error.message ?? '';

            if (message === 'ITEM_CREATE_FORBIDDEN') {
                return response.status(403).json({
                    error: { code: 'FORBIDDEN', message: 'Your account cannot create inventory items.' },
                });
            }

            if (message === 'ITEM_CREATE_INVALID' || error.code === '23514') {
                return response.status(400).json({
                    error: { code: 'INVALID_ITEM', message: 'Check the item details and quantities.' },
                });
            }
            if (message.includes('DUPLICATE_CODE') || error.code === '23505') {
                return response.status(409).json({
                    error: { code: 'DUPLICATE_CODE', message: `Item code "${trimmedCode}" already exists.` },
                });
            }
            if (message.includes('INVALID_CATEGORY_TYPE') || error.code === '23503') {
                return response.status(400).json({
                    error: { code: 'INVALID_CATEGORY_TYPE', message: 'Selected category does not match the item type.' },
                });
            }
            throw error;
        }

        if (!data?.id || data.code !== trimmedCode || data.name !== trimmedName) {
            throw new Error('Creation result unavailable');
        }

        // INFO only after the database confirms the item and initial stock transaction.
        console.log('[INFO] admin_inventory.create_completed');

        return response.status(201).json({ ok: true, item: data });
    } catch {
        // ERROR for an unconfirmed outcome; details may contain private database content.
        console.error('[ERROR] admin_inventory.create_failed nextAction=check_item_code_before_retry');

        return response.status(503).json({
            error: { code: 'CREATE_FAILED', message: 'Unable to confirm creation. Check whether this item code exists before trying again.' },
        });
    }
}

module.exports = { adjustStock, createItem };
