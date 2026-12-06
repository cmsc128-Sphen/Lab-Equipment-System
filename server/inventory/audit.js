const { uuidPattern, validTimestamp } = require('../contracts/validation');

const auditActions = new Set([
    'created', 'details_edited', 'stock_added', 'stock_removed', 'stock_changed',
    'rationing_changed', 'repaired', 'disposed', 'retired', 'reactivated',
]);

const auditColumns = [
    'id', 'item_id', 'item_code', 'actor_id', 'actor_name', 'action', 'operation_id',
    'source', 'source_id', 'unit', 'quantity_scale', 'before_state', 'after_state',
    'details', 'reason', 'created_at',
].join(',');

async function listInventoryAudit(request, response) {
    const { id } = request.params;

    const { page = '1', limit = '20', action = 'all' } = request.query;

    const validQuery = uuidPattern.test(id)
        && typeof page === 'string' && /^\d+$/.test(page) && Number(page) >= 1 && Number(page) <= 10000
        && typeof limit === 'string' && /^\d+$/.test(limit) && Number(limit) >= 1 && Number(limit) <= 50
        && typeof action === 'string' && (action === 'all' || auditActions.has(action))
        && Object.keys(request.query).every((key) => ['page', 'limit', 'action'].includes(key));

    if (!validQuery) {
        return response.status(400).json({
            error: { code: 'INVALID_AUDIT_QUERY', message: 'Use a valid item, audit action, page and limit (1–50).' },
        });
    }

    const pageNumber = Number(page);

    const pageSize = Number(limit);

    const offset = (pageNumber - 1) * pageSize;

    // INFO before the staff-scoped read; filters contain no personal audit content.
    console.log(`[INFO] inventory_audit.fetch_started page=${pageNumber} limit=${pageSize}`);

    try {
        let query = request.auth.supabase
            .from('inventory_audit_events')
            .select(auditColumns, { count: 'exact' })
            .eq('item_id', id);

        if (action !== 'all') {
            query = query.eq('action', action);
        }

        const { data, count, error } = await query
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .range(offset, offset + pageSize - 1)
            .abortSignal(AbortSignal.timeout(10000));

        if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count < 0
            || data.length > pageSize || count < offset + data.length && data.length > 0
            || data.some((entry) => entry.item_id !== id || !uuidPattern.test(entry.id ?? '')
                || !auditActions.has(entry.action) || !validTimestamp(entry.created_at))) {
            throw new Error('Inventory audit unavailable');
        }

        // INFO after a successful bounded read; zero rows is valid for items with no new audit events.
        console.log(`[INFO] inventory_audit.fetch_completed count=${data.length} total=${count}`);

        return response.json({
            entries: data,
            total: count,
            page: pageNumber,
            limit: pageSize,
            truncated: offset + data.length < count,
        });
    } catch {
        // ERROR hides upstream details while exposing a safe read-only retry action.
        console.error('[ERROR] inventory_audit.fetch_failed nextAction=retry_read');

        return response.status(503).json({
            error: { code: 'INVENTORY_AUDIT_UNAVAILABLE', message: 'Unable to load inventory history. Please retry.' },
        });
    }
}

module.exports = { listInventoryAudit };
