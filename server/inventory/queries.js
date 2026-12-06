const { quantityScale } = require('../contracts/validation');

const { parsePagination } = require('./validation');

const inventoryColumns = [
    'id', 'code', 'name', 'name_lower', 'specification', 'type', 'category_id',
    'is_rationed', 'ration_limit', 'ration_note', 'unit', 'quantity_scale', 'total', 'available', 'reserved', 'checked_out',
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

    if (row.quantity_scale !== quantityScale || !Object.values(stock).every((quantity) => Number.isSafeInteger(quantity) && quantity >= 0)) {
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
        isRationed: row.is_rationed ?? false,
        rationLimit: row.ration_limit ?? null,
        rationNote: row.ration_note ?? '',
        location: row.location,
        tags: row.tags,
        rationed: row.is_rationed,
        rationExplanation: row.ration_note,
        chemical: row.chemical,
        searchText,
        isActive: row.is_active,
        primaryImage: null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

async function listStudentInventory(request, response) {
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
}

async function listStaffInventory(request, response) {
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
}

async function listCategories(request, response) {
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
}

module.exports = { listStudentInventory, listStaffInventory, listCategories };
