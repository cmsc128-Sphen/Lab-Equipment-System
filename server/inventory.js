const express = require('express');

const { createAuthenticationMiddleware, requireRoles } = require('./auth');

const inventoryColumns = [
    'id', 'code', 'name', 'name_lower', 'specification', 'type', 'category_id',
    'unit', 'quantity_scale', 'total', 'available', 'reserved', 'checked_out',
    'unusable', 'status', 'location', 'tags', 'chemical', 'is_active', 'created_at', 'updated_at',
    'category:categories!items_category_id_type_fkey!inner(name,is_active)',
].join(',');

function toInventoryItem(row) {
    const stock = {
        total: row.total,
        available: row.available,
        reserved: row.reserved,
        checkedOut: row.checked_out,
        unusable: row.unusable,
    };

    if (row.quantity_scale !== 100 || !Object.values(stock).every((quantity) => Number.isSafeInteger(quantity) && quantity >= 0)) {
        throw new Error('Inventory quantities are invalid.');
    }

    const searchText = [row.name, row.code, row.specification, row.category.name,
        ...(row.tags || []), JSON.stringify(row.chemical || {})].join(' ').toLowerCase();

    // Keep the current pages' camelCase contract; quantities remain integer hundredths.
    return {
        id: row.id,
        code: row.code,
        name: row.name,
        nameLower: row.name_lower,
        specification: row.specification,
        type: row.type,
        categoryId: row.category_id,
        categoryName: row.category.name,
        unit: row.unit,
        quantityScale: row.quantity_scale,
        stock,
        status: row.status,
        location: row.location,
        tags: row.tags,
        chemical: row.chemical,
        searchText,
        isActive: row.is_active,
        primaryImage: null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

// Same rules as the student catalogue: page 1-10000, limit 1-200, nothing else.
function parsePagination(query) {
    const pageText = query.page ?? '1';

    const limitText = query.limit ?? '200';

    const page = Number(pageText);

    const limit = Number(limitText);

    const valid = typeof pageText === 'string' && /^\d+$/.test(pageText)
        && typeof limitText === 'string' && /^\d+$/.test(limitText)
        && Number.isInteger(page) && page >= 1 && page <= 10000
        && Number.isInteger(limit) && limit >= 1 && limit <= 200
        && Object.keys(query).every((key) => ['page', 'limit'].includes(key));

    return valid ? { page, limit, offset: (page - 1) * limit } : null;
}

function createInventoryRouter(authenticate = createAuthenticationMiddleware()) {
    const router = express.Router();

    router.get('/items', authenticate, async (request, response) => {
        const pageText = request.query.page ?? '1';

        const limitText = request.query.limit ?? '200';

        const page = Number(pageText);

        const limit = Number(limitText);

        const validQuery = typeof pageText === 'string' && /^\d+$/.test(pageText)
            && typeof limitText === 'string' && /^\d+$/.test(limitText)
            && Number.isInteger(page) && page >= 1 && page <= 10000
            && Number.isInteger(limit) && limit >= 1 && limit <= 200
            && Object.keys(request.query).every((key) => ['page', 'limit'].includes(key));

        if (!validQuery) {
            return response.status(400).json({
                error: { code: 'INVALID_PAGINATION', message: 'Use page 1–10000 and limit 1–200.' },
            });
        }

        const offset = (page - 1) * limit;

        // INFO before the user-scoped query; pagination contains no private user data.
        console.log(`[INFO] inventory.fetch_started page=${page} limit=${limit}`);

        try {
            const { data, count, error } = await request.auth.supabase
                .from('items')
                .select(inventoryColumns, { count: 'exact' })
                .eq('is_active', true)
                .eq('category.is_active', true)
                .order('name_lower')
                .order('id')
                .range(offset, offset + limit - 1)
                .abortSignal(AbortSignal.timeout(10000));

            if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count < 0) {
                throw new Error('The catalogue could not be retrieved.');
            }

            const items = data.map(toInventoryItem);

            // INFO after retrieval; zero items is a valid empty catalogue/page.
            console.log(`[INFO] inventory.fetch_completed page=${page} count=${items.length} total=${count}`);

            return response.json({ items, total: count, page, limit, truncated: offset + items.length < count });
        } catch {
            // ERROR on query/validation failure; omit provider messages and allow a later retry.
            console.error('[ERROR] inventory.fetch_failed nextAction=return_error');

            return response.status(503).json({
                error: { code: 'INVENTORY_UNAVAILABLE', message: 'Unable to load inventory. Please try again.' },
            });
        }
    });

    // Staff view: every item (including retired ones) with all stock buckets.
    // Rows are still filtered by the caller's own RLS policies, because the query
    // runs through the user-scoped client.
    router.get('/admin/inventory', authenticate, requireRoles('lab_aid', 'admin'), async (request, response) => {
        const pagination = parsePagination(request.query);

        if (!pagination) {
            return response.status(400).json({
                error: { code: 'INVALID_PAGINATION', message: 'Use page 1–10000 and limit 1–200.' },
            });
        }

        const { page, limit, offset } = pagination;

        console.log(`[INFO] admin_inventory.fetch_started page=${page} limit=${limit}`);

        try {
            const { data, count, error } = await request.auth.supabase
                .from('items')
                .select(inventoryColumns, { count: 'exact' })
                .order('name_lower')
                .order('id')
                .range(offset, offset + limit - 1)
                .abortSignal(AbortSignal.timeout(10000));

            if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count < 0) {
                throw new Error('The staff inventory could not be retrieved.');
            }

            const items = data.map(toInventoryItem);

            console.log(`[INFO] admin_inventory.fetch_completed page=${page} count=${items.length} total=${count}`);

            return response.json({ items, total: count, page, limit, truncated: offset + items.length < count });
        } catch {
            console.error('[ERROR] admin_inventory.fetch_failed nextAction=return_error');

            return response.status(503).json({
                error: { code: 'INVENTORY_UNAVAILABLE', message: 'Unable to load inventory. Please try again.' },
            });
        }
    });

    router.post('/admin/inventory/:id/adjust', authenticate, requireRoles('lab_aid', 'admin'), async (request, response) => {
        const { id } = request.params;
        const { adjustmentType, quantity, expectedUpdatedAt, reason, operationId } = request.body ?? {};

        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

        if (!uuid.test(id) || typeof operationId !== 'string' || !uuid.test(operationId)
            || typeof expectedUpdatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(expectedUpdatedAt)
            || !Number.isFinite(Date.parse(expectedUpdatedAt)) || !['add', 'remove'].includes(adjustmentType)
            || !Number.isSafeInteger(quantity) || quantity <= 0
            || typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 2000) {
            return response.status(400).json({
                error: { code: 'INVALID_ADJUSTMENT', message: 'Provide a valid adjustment type, positive quantity, and reason.' },
            });
        }

        // INFO before the user-scoped RPC; no free-form reason or identity is logged.
        console.log(`[INFO] admin_inventory.adjust_started action=${adjustmentType}`);

        try {
            const { data, error } = await request.auth.supabase.rpc('adjust_inventory_stock', {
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
    });

    return router;
}

module.exports = { createInventoryRouter };
