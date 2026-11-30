const express = require('express');

const { createAuthenticationMiddleware, requireRoles } = require('./auth');

const inventoryColumns = [
    'id', 'code', 'name', 'name_lower', 'specification', 'type', 'category_id',
    'unit', 'quantity_scale', 'total', 'available', 'reserved', 'checked_out',
    'unusable', 'status', 'low_stock_threshold', 'return_policy', 'location', 'tags', 'chemical', 'is_active', 'created_at', 'updated_at',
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
        lowStockThreshold: row.low_stock_threshold,
        returnPolicy: row.return_policy,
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

    router.get('/admin/categories', authenticate, requireRoles('lab_aid', 'admin'), async (request, response) => {
        try {
            const { data, error } = await request.auth.supabase
                .from('categories')
                .select('id, name, type, sort_order, is_active')
                .eq('is_active', true)
                .order('sort_order')
                .order('name')
                .abortSignal(AbortSignal.timeout(10000));

            if (error || !Array.isArray(data)) {
                throw new Error('Categories could not be retrieved.');
            }

            return response.json({
                categories: data.map((row) => ({
                    id: row.id,
                    name: row.name,
                    type: row.type,
                })),
            });
        } catch {
            console.error('[ERROR] admin_categories.fetch_failed nextAction=return_error');
            return response.status(503).json({
                error: { code: 'CATEGORIES_UNAVAILABLE', message: 'Unable to load categories. Please try again.' },
            });
        }
    });

    router.post('/admin/inventory', authenticate, requireRoles('lab_aid', 'admin'), async (request, response) => {
        const {
            code,
            name,
            specification = '',
            type,
            categoryId,
            unit,
            returnPolicy,
            location = '',
            initialStock = 0,
            lowStockThreshold = 0,
            reason = 'Initial inventory entry',
        } = request.body ?? {};

        const trimmedCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
        const trimmedName = typeof name === 'string' ? name.trim() : '';
        const trimmedLocation = typeof location === 'string' ? location.trim() : '';
        const trimmedSpec = typeof specification === 'string' ? specification.trim() : '';
        const trimmedReason = typeof reason === 'string' ? reason.trim() : '';

        if (!/^[A-Z0-9][A-Z0-9-]{0,49}$/.test(trimmedCode)) {
            return response.status(400).json({
                error: { code: 'INVALID_CODE', message: 'Code must be 1–50 uppercase letters, numbers, or hyphens.' },
            });
        }

        if (trimmedName.length < 1 || trimmedName.length > 200) {
            return response.status(400).json({
                error: { code: 'INVALID_NAME', message: 'Name is required (1–200 characters).' },
            });
        }

        if (!['equipment', 'chemical', 'disposable'].includes(type)) {
            return response.status(400).json({
                error: { code: 'INVALID_TYPE', message: 'Type must be equipment, chemical, or disposable.' },
            });
        }

        if (typeof categoryId !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(categoryId.trim()) || categoryId.trim().length > 100) {
            return response.status(400).json({
                error: { code: 'INVALID_CATEGORY', message: 'Category is required.' },
            });
        }

        if (!['pcs', 'mL', 'L', 'mg', 'g', 'kg'].includes(unit)) {
            return response.status(400).json({
                error: { code: 'INVALID_UNIT', message: 'Invalid unit.' },
            });
        }

        if (type !== 'chemical' && unit !== 'pcs') {
            return response.status(400).json({
                error: { code: 'INCONSISTENT_UNIT', message: 'Equipment and disposable items must use pcs.' },
            });
        }

        if (!['reusable', 'consumable_reconcile', 'no_return'].includes(returnPolicy)) {
            return response.status(400).json({
                error: { code: 'INVALID_RETURN_POLICY', message: 'Invalid return policy.' },
            });
        }

        if (!Number.isSafeInteger(initialStock) || initialStock < 0) {
            return response.status(400).json({
                error: { code: 'INVALID_INITIAL_STOCK', message: 'Initial stock must be a non-negative integer in hundredths.' },
            });
        }

        if (unit === 'pcs' && initialStock % 100 !== 0) {
            return response.status(400).json({
                error: { code: 'WHOLE_PIECES_ONLY', message: 'Whole pieces only for pcs items.' },
            });
        }

        if (!Number.isSafeInteger(lowStockThreshold) || lowStockThreshold < 0) {
            return response.status(400).json({
                error: { code: 'INVALID_THRESHOLD', message: 'Low-stock threshold must be non-negative.' },
            });
        }

        if (unit === 'pcs' && lowStockThreshold % 100 !== 0) {
            return response.status(400).json({
                error: { code: 'WHOLE_PIECES_ONLY', message: 'Use whole pieces for the low-stock threshold.' },
            });
        }

        if (typeof location !== 'string' || trimmedLocation.length > 200
            || typeof specification !== 'string' || trimmedSpec.length > 1000
            || typeof reason !== 'string' || trimmedReason.length > 2000) {
            return response.status(400).json({
                error: { code: 'INVALID_DETAILS', message: 'Check the location, specification, and stock reason lengths.' },
            });
        }

        // INFO when a validated create attempt reaches the database; no user content is logged.
        console.log('[INFO] admin_inventory.create_started');

        try {
            const { data, error } = await request.auth.supabase.rpc('create_inventory_item', {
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
    });

    return router;
}

module.exports = { createInventoryRouter };
