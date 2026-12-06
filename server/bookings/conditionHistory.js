const { uuidPattern, validTimestamp } = require('../contracts/validation');

const { completeRows } = require('./activity');

async function bounded(query, signal, maximum = 50) {
    const result = await query.order('created_at', { ascending: false }).order('id')
        .range(0, maximum - 1).abortSignal(signal);

    if (result.error || !Array.isArray(result.data) || !Number.isSafeInteger(result.count)
        || result.data.length !== Math.min(maximum, result.count)) throw new Error('Incomplete condition history');

    return { rows: result.data, truncated: result.count > maximum };
}

async function getConditionHistory(request, response) {
    const { id } = request.params;

    const { at = null } = request.query;

    if (!uuidPattern.test(id) || (at !== null && !validTimestamp(at)) || Object.keys(request.query).some((key) => key !== 'at')) {
        return response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Use a valid record and history date.' } });
    }

    console.log('[INFO] condition_history.read_started');

    try {
        const supabase = request.auth.supabase;

        const signal = AbortSignal.timeout(20000);

        const booking = await supabase.from('requests').select('id').eq('id', id).maybeSingle().abortSignal(signal);

        if (booking.error) throw new Error('Record unavailable');

        if (!booking.data) return response.status(404).json({ error: { code: 'RECORD_NOT_FOUND', message: 'Booking not found.' } });

        const before = (query) => at ? query.lte('created_at', at) : query;

        const reports = await bounded(before(supabase.from('return_requests').select('id,return_no,created_at', { count: 'exact' }).eq('request_id', id)), signal);

        const sources = reports.rows.length ? await completeRows(supabase.from('return_inspection_items')
            .select('return_item_id,return_request_id,notes', { count: 'exact' }).in('return_request_id', reports.rows.map((row) => row.id)), signal, 5000) : [];

        const damage = sources.length ? await bounded(before(supabase.from('damage_incidents')
            .select('id,item_id,source_return_item_id,unit,qty_damaged,created_at', { count: 'exact' })
            .in('source_return_item_id', sources.map((row) => row.return_item_id))), signal) : { rows: [], truncated: false };

        const resolutions = damage.rows.length ? await bounded(before(supabase.from('damage_resolutions')
            .select('id,incident_id,item_id,action,quantity,actor_id,reason,created_at', { count: 'exact' })
            .in('incident_id', damage.rows.map((row) => row.id))), signal) : { rows: [], truncated: false };

        const usages = await completeRows(before(supabase.from('chemical_usage_records')
            .select('id,request_item_id,item_id,unit,qty_issued,active_revision_id,updated_at,created_at', { count: 'exact' }).eq('request_id', id)), signal);

        const revisions = usages.length ? await bounded(before(supabase.from('chemical_usage_revisions')
            .select('id,usage_id,used,discarded,qty_issued,actor_id,reason,created_at', { count: 'exact' })
            .in('usage_id', usages.map((row) => row.id))), signal) : { rows: [], truncated: false };

        const actorIds = [...new Set([...resolutions.rows, ...revisions.rows].map((row) => row.actor_id))];

        const actors = actorIds.length ? await completeRows(supabase.from('profiles')
            .select('id,first_name,last_name', { count: 'exact' }).in('id', actorIds), signal, 200) : [];

        console.log('[INFO] condition_history.read_completed');

        return response.json({ requestId: id, at, actors,
            damage: damage.rows.map((row) => ({ ...row, notes: sources.find((line) => line.return_item_id === row.source_return_item_id)?.notes,
                source: reports.rows.find((report) => report.id === sources.find((line) => line.return_item_id === row.source_return_item_id)?.return_request_id) })),
            resolutions: resolutions.rows,
            usages: usages.map((usage) => at ? { ...usage, active_revision_id: undefined, updated_at: undefined } : usage),
            revisions: revisions.rows,
            truncated: reports.truncated || damage.truncated || resolutions.truncated || revisions.truncated,
        });
    } catch {
        console.error('[ERROR] condition_history.read_failed nextAction=retry_read');

        return response.status(503).json({ error: { code: 'CONDITION_HISTORY_UNAVAILABLE', message: 'Unable to load complete condition history. Retry the read.' } });
    }
}

module.exports = { getConditionHistory };
