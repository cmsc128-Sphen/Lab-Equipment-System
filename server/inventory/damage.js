const { uuidPattern } = require('../contracts/validation');

const { completeRows } = require('../bookings/activity');

async function listDamageIncidents(request, response) {
    const { id } = request.params;

    const { page = '1', limit = '20' } = request.query;

    if (!uuidPattern.test(id) || typeof page !== 'string' || typeof limit !== 'string' || !/^\d+$/.test(page) || !/^\d+$/.test(limit)
        || Number(page) < 1 || Number(page) > 10000 || Number(limit) < 1 || Number(limit) > 50
        || Object.keys(request.query).some((key) => !['page', 'limit'].includes(key))) {
        return response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Use a valid item and bounded incident page.' } });
    }

    console.log(`[INFO] inventory_damage.fetch_started page=${Number(page)}`);

    try {
        const offset = (Number(page) - 1) * Number(limit);

        const result = await request.auth.supabase.from('damage_incidents')
            .select('id,item_id,source_return_item_id,unit,qty_damaged,qty_repaired,qty_disposed,qty_unresolved,created_at,updated_at', { count: 'exact' })
            .eq('item_id', id).order('created_at', { ascending: false }).order('id')
            .range(offset, offset + Number(limit) - 1).abortSignal(AbortSignal.timeout(10000));

        if (result.error || !Array.isArray(result.data) || !Number.isSafeInteger(result.count)
            || result.data.some((row) => row.item_id !== id || !uuidPattern.test(row.id)
                || !Number.isSafeInteger(row.qty_unresolved) || row.qty_unresolved < 0)) {
            throw new Error('Incomplete damage incidents');
        }

        const signal = AbortSignal.timeout(10000);

        const sources = result.data.length ? await completeRows(request.auth.supabase.from('return_inspection_items')
            .select('return_item_id,return_request_id,inspection_id,notes', { count: 'exact' })
            .in('return_item_id', result.data.map((row) => row.source_return_item_id)), signal, 50) : [];

        if (sources.length !== result.data.length) throw new Error('Incomplete incident sources');

        const returnIds = [...new Set(sources.map((row) => row.return_request_id))];

        const returns = returnIds.length ? await completeRows(request.auth.supabase.from('return_requests')
            .select('id,request_id,return_no', { count: 'exact' }).in('id', returnIds), signal, 50) : [];

        if (returns.length !== returnIds.length) throw new Error('Incomplete incident returns');

        const incidents = result.data.map((row) => {
            const source = sources.find((entry) => entry.return_item_id === row.source_return_item_id);

            return { ...row, notes: source.notes, inspection_id: source.inspection_id,
                source: returns.find((entry) => entry.id === source.return_request_id) };
        });

        console.log(`[INFO] inventory_damage.fetch_completed count=${result.data.length}`);

        return response.json({ incidents, total: result.count, page: Number(page), limit: Number(limit) });
    } catch {
        console.error('[ERROR] inventory_damage.fetch_failed nextAction=retry_read');

        return response.status(503).json({ error: { code: 'DAMAGE_UNAVAILABLE', message: 'Unable to load damage incidents. Try again.' } });
    }
}

module.exports = { listDamageIncidents };
