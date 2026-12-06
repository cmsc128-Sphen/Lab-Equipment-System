const { uuidPattern, validTimestamp } = require('../contracts/validation');

const { submissionStatuses } = require('./contracts');

const { loadActivity, completeRows, requestColumns, itemColumns } = require('./activity');

const staffColumns = `${requestColumns},requester_snapshot,reviewed_by,reviewed_at`;

function pageFilters(query, allowed) {
    const { page = '1', limit = '20', search = '' } = query;

    if (Object.keys(query).some((key) => !allowed.includes(key))
        || typeof page !== 'string' || !/^\d+$/.test(page) || Number(page) < 1 || Number(page) > 10000
        || typeof limit !== 'string' || !/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 20
        || typeof search !== 'string' || search.length > 100) return null;

    return { page: Number(page), limit: Number(limit), search: search.trim() };
}

function searchPattern(search) {
    const pattern = `%${search.replace(/[\\%_*]/g, (value) => `\\${value}`)}%`;

    return { pattern, quoted: pattern.replaceAll('\\', '\\\\').replaceAll('"', '\\"') };
}

async function enrichRecord(supabase, booking, signal, history = false) {
    const [items, activity] = await Promise.all([
        completeRows(supabase.from('request_items').select(itemColumns, { count: 'exact' }).eq('request_id', booking.id).order('id'), signal),
        loadActivity(supabase, booking, signal, history),
    ]);

    return { ...booking, items, activity };
}

async function listStaffRecords(request, response) {
    const filters = pageFilters(request.query, ['page', 'limit', 'search', 'status', 'dateRange', 'condition']);

    const { status = 'all', dateRange = 'semester', condition = 'all' } = request.query;

    if (!filters || typeof status !== 'string' || !['all', 'active', ...Object.keys(submissionStatuses)].includes(status)
        || typeof dateRange !== 'string' || !['all', 'semester'].includes(dateRange)
        || !['all', 'good', 'damaged', 'outstanding', 'missing', 'loss'].includes(condition)) {
        return response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Check the records filters or page.' } });
    }

    // INFO before paginating requests; filters and student details are not logged.
    console.log(`[INFO] staff_records.list_started page=${filters.page}`);

    try {
        const signal = AbortSignal.timeout(20000);

        const supabase = request.auth.supabase;

        const conditionRelation = condition === 'missing' ? ',condition_lines:missing_incidents!inner()'
            : condition !== 'all' ? ',condition_lines:request_fulfillments!inner()' : '';

        let query = supabase.from('requests').select(staffColumns + conditionRelation + (filters.search ? ',matched_items:request_items!request_items_request_id_fkey()' : ''), { count: 'exact' });

        if (condition !== 'all') {
            const column = { good: 'qty_returned_good', damaged: 'qty_returned_damaged', outstanding: 'qty_outstanding', missing: 'qty_unresolved', loss: 'qty_loss_resolved' }[condition];

            query = query.gt(`condition_lines.${column}`, 0);
        }

        if (status === 'active') query = query.in('status', ['claimed', 'return_pending']);
        else if (status !== 'all') query = query.eq('status', status);

        if (dateRange === 'semester') {
            const parts = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'numeric', timeZone: 'Asia/Manila' }).formatToParts(new Date());

            const year = parts.find((part) => part.type === 'year').value;

            const month = Number(parts.find((part) => part.type === 'month').value);

            query = query.gte('created_at', `${year}-${month >= 8 ? '08' : month >= 6 ? '06' : '01'}-01T00:00:00+08:00`);
        }

        if (filters.search) {
            const { pattern, quoted } = searchPattern(filters.search);

            query = query.ilike('matched_items.item_name', pattern).or(
                `request_no.ilike."${quoted}",requester_snapshot->>name.ilike."${quoted}",requester_snapshot->>id_number.ilike."${quoted}",matched_items.not.is.null`,
            );
        }

        const result = await query.order('created_at', { ascending: false }).order('id')
            .range((filters.page - 1) * filters.limit, filters.page * filters.limit - 1).abortSignal(signal);

        if (result.error || !Array.isArray(result.data) || !Number.isSafeInteger(result.count) || result.count < 0) throw new Error('Records unavailable');

        const items = await Promise.all(result.data.map((booking) => enrichRecord(supabase, booking, signal)));

        // INFO after complete request summaries are loaded, including an empty page.
        console.log(`[INFO] staff_records.list_completed count=${items.length}`);

        return response.json({ items, total: result.count, page: filters.page, limit: filters.limit, truncated: filters.page * filters.limit < result.count });
    } catch {
        // ERROR for an incomplete read; no partial audit record is returned.
        console.error('[ERROR] staff_records.list_failed nextAction=retry');

        return response.status(503).json({ error: { code: 'RECORDS_UNAVAILABLE', message: 'Unable to load staff records. Try again.' } });
    }
}

async function loadStaffRecord(supabase, id, signal) {
    const result = await supabase.from('requests').select(staffColumns).eq('id', id).maybeSingle().abortSignal(signal);

    if (result.error) throw new Error('Record unavailable');

    if (!result.data) return null;

    const record = await enrichRecord(supabase, result.data, signal, true);

    const events = await supabase.from('notification_events').select('id,event_type,created_at,payload')
        .eq('request_id', id).in('event_type', ['booking.submitted', 'booking.approved', 'booking.denied', 'booking.ready'])
        .order('created_at').limit(10).abortSignal(signal);

    if (events.error || !Array.isArray(events.data)) throw new Error('Event history unavailable');

    const actorIds = [...new Set([
        record.reviewed_by, record.cancelled_by,
        ...(record.activity?.fulfillments ?? []).map((line) => line.issued_by),
        ...(record.activity?.inspections ?? []).map((inspection) => inspection.inspected_by),
        ...events.data.map((event) => event.payload?.actorId),
    ].filter(Boolean))];

    const actors = actorIds.length ? await completeRows(supabase.from('profiles').select('id,first_name,last_name', { count: 'exact' }).in('id', actorIds), signal, 200) : [];

    return { ...record, events: events.data, actors,
        snapshots: (record.activity?.inspections ?? []).map((entry) => ({ id: entry.id, at: entry.created_at })) };
}

async function applySnapshot(supabase, record, snapshot, signal) {
    if (!record.activity) return null;

    const checkout = record.activity.fulfillments.find((line) => line.qty_issued > 0)?.issued_at;

    const inspection = record.activity.inspections.find((entry) => entry.id === snapshot);

    const cutoff = snapshot === 'checkout' ? checkout : inspection?.created_at;

    if (!validTimestamp(cutoff)) return null;

    const lines = record.activity.fulfillments.map((line) => ({ ...line }));

    if (snapshot === 'checkout') {
        for (const line of lines) {
            Object.assign(line, { qty_returned_good: 0, qty_returned_damaged: 0, qty_loss_resolved: 0,
                qty_outstanding: line.is_returnable ? line.qty_issued : 0 });
        }
    } else {
        // The selected snapshot is among the latest 50 inspections, so all later inspections are present.
        const later = record.activity.inspections.filter((entry) => entry.created_at > cutoff);

        const returnItemIds = later.flatMap((entry) => entry.items.map((line) => line.return_item_id));

        const links = returnItemIds.length
            ? await completeRows(supabase.from('return_request_items').select('id,request_item_id', { count: 'exact' }).in('id', returnItemIds), signal, 5000)
            : [];

        for (const entry of later) {
            for (const observation of entry.items) {
                const target = lines.find((line) => line.request_item_id === links.find((link) => link.id === observation.return_item_id)?.request_item_id);

                if (!target) throw new Error('Snapshot line unavailable');

                target.qty_returned_good -= observation.qty_good;
                target.qty_returned_damaged -= observation.qty_damaged;
            }
        }

        const losses = await completeRows(supabase.from('missing_resolutions').select(
            'quantity,incident:missing_incidents!inner(request_id,request_item_id)', { count: 'exact' },
        ).eq('incident.request_id', record.id).eq('outcome', 'loss').gt('created_at', cutoff), signal, 1000);

        for (const loss of losses) {
            const target = lines.find((line) => line.request_item_id === loss.incident.request_item_id);

            if (!target) throw new Error('Snapshot loss unavailable');

            target.qty_loss_resolved -= loss.quantity;
        }

        for (const line of lines) {
            line.qty_outstanding = line.is_returnable ? line.qty_issued - line.qty_returned_good - line.qty_returned_damaged - line.qty_loss_resolved : 0;

            if ([line.qty_returned_good, line.qty_returned_damaged, line.qty_loss_resolved, line.qty_outstanding].some((quantity) => quantity < 0)) throw new Error('Invalid snapshot balance');
        }
    }

    const chemicalUsages = await Promise.all(record.activity.chemicalUsages.map(async (usage) => {
        const result = await supabase.from('chemical_usage_revisions').select('id,usage_id,used,discarded')
            .eq('usage_id', usage.id).lte('created_at', cutoff).order('created_at', { ascending: false }).order('id').limit(1).abortSignal(signal);

        if (result.error || !Array.isArray(result.data)) throw new Error('Snapshot usage unavailable');

        return { ...usage, revision: result.data[0] ?? null };
    }));

    const pendingChemical = lines.some((line) => line.qty_issued > 0 && record.items.find((item) => item.id === line.request_item_id)?.item_type === 'chemical'
        && !chemicalUsages.find((usage) => usage.request_item_id === line.request_item_id)?.revision);

    const received = snapshot === 'checkout' ? { data: [] } : await supabase.from('return_inspections').select(
        'created_at,report:return_requests!inner(request_id),received:return_inspection_items!inner()',
    ).eq('report.request_id', record.id).lte('created_at', cutoff)
        .or('qty_good.gt.0,qty_damaged.gt.0', { referencedTable: 'received' })
        .order('created_at', { ascending: false }).order('id').limit(1).abortSignal(signal);

    if (received.error || !Array.isArray(received.data)) throw new Error('Snapshot return date unavailable');

    const reports = snapshot === 'checkout' ? [] : await completeRows(supabase.from('return_requests').select(
        'id,inspections:return_inspections(created_at)', { count: 'exact' },
    ).eq('request_id', record.id).lte('created_at', cutoff), signal, 1000);

    const awaitingInspection = reports.some((report) => {
        const observation = Array.isArray(report.inspections) ? report.inspections[0] : report.inspections;

        return !observation || observation.created_at > cutoff;
    });

    return {
        ...record,
        status: awaitingInspection ? 'return_pending' : lines.some((line) => line.qty_outstanding > 0) || pendingChemical ? 'claimed' : 'closed',
        snapshot: { key: snapshot, at: cutoff },
        activity: { ...record.activity, fulfillments: lines, chemicalUsages,
            inspections: snapshot === 'checkout' ? [] : record.activity.inspections.filter((entry) => entry.created_at <= cutoff),
            latestReturnAt: received.data[0]?.created_at ?? null },
    };
}

async function getStaffRecord(request, response) {
    const { snapshot } = request.query;

    if (!uuidPattern.test(request.params.id) || Object.keys(request.query).some((key) => key !== 'snapshot')
        || (snapshot !== undefined && snapshot !== 'checkout' && !uuidPattern.test(snapshot))) {
        return response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Use a valid record or snapshot link.' } });
    }

    // INFO before a staff-only history read; identifiers and personal content are omitted.
    console.log('[INFO] staff_records.detail_started');

    try {
        const signal = AbortSignal.timeout(20000);

        let record = await loadStaffRecord(request.auth.supabase, request.params.id, signal);

        if (record && snapshot) record = await applySnapshot(request.auth.supabase, record, snapshot, signal);

        if (!record) return response.status(404).json({ error: { code: 'RECORD_NOT_FOUND', message: 'Record or snapshot not found.' } });

        // INFO only after current or historical balances have been reconstructed successfully.
        console.log(`[INFO] staff_records.detail_completed snapshot=${Boolean(snapshot)}`);

        return response.json({ record });
    } catch {
        // ERROR rather than presenting incomplete history as an audit snapshot.
        console.error('[ERROR] staff_records.detail_failed nextAction=retry');

        return response.status(503).json({ error: { code: 'RECORDS_UNAVAILABLE', message: 'Unable to load the complete record. Try again.' } });
    }
}

async function listStaffReturns(request, response) {
    const filters = pageFilters(request.query, ['page', 'limit', 'search', 'status']);

    const { status = 'awaiting_inspection' } = request.query;

    if (!filters || !['awaiting_inspection', 'inspected', 'all'].includes(status)) {
        return response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Check the return filters.' } });
    }

    // INFO before loading a bounded page of submitted return reports.
    console.log(`[INFO] staff_returns.list_started page=${filters.page}`);

    try {
        let query = request.auth.supabase.from('return_requests').select(
            'id,return_no,request_id,status,created_at,updated_at,booking:requests!inner(request_no,requester_snapshot,return_date,status)'
                + (filters.search ? ',matched_booking:requests()' : ''), { count: 'exact' },
        );

        if (status !== 'all') query = query.eq('status', status);

        if (filters.search) {
            const { quoted } = searchPattern(filters.search);

            // Empty matching embed filters the report, while the separate booking embed stays complete.
            query = query.or(`request_no.ilike."${quoted}",requester_snapshot->>name.ilike."${quoted}",requester_snapshot->>id_number.ilike."${quoted}"`, { referencedTable: 'matched_booking' })
                .or(`return_no.ilike."${quoted}",matched_booking.not.is.null`);
        }

        const result = await query.order('created_at').order('id')
            .range((filters.page - 1) * filters.limit, filters.page * filters.limit - 1).abortSignal(AbortSignal.timeout(15000));

        if (result.error || !Array.isArray(result.data) || !Number.isSafeInteger(result.count)) throw new Error('Returns unavailable');

        // INFO after a complete page, including the no-reports state.
        console.log(`[INFO] staff_returns.list_completed count=${result.data.length}`);

        return response.json({ items: result.data, total: result.count, page: filters.page, limit: filters.limit, truncated: filters.page * filters.limit < result.count });
    } catch {
        // ERROR for an unavailable queue; users can explicitly retry.
        console.error('[ERROR] staff_returns.list_failed nextAction=retry');

        return response.status(503).json({ error: { code: 'RETURNS_UNAVAILABLE', message: 'Unable to load return requests. Try again.' } });
    }
}

async function getStaffReturn(request, response) {
    if (!uuidPattern.test(request.params.id) || Object.keys(request.query).length) {
        return response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Use a valid return reference.' } });
    }

    // INFO before reading a staff-owned workflow view; no borrower identifiers are logged.
    console.log('[INFO] staff_returns.detail_started');

    try {
        const signal = AbortSignal.timeout(20000);

        const supabase = request.auth.supabase;

        const result = await supabase.from('return_requests').select('id,return_no,request_id,status,notes,created_at,updated_at')
            .eq('id', request.params.id).maybeSingle().abortSignal(signal);

        if (result.error) throw new Error('Return unavailable');

        if (!result.data) return response.status(404).json({ error: { code: 'RETURN_NOT_FOUND', message: 'Return request not found.' } });

        const [record, items] = await Promise.all([
            loadStaffRecord(supabase, result.data.request_id, signal),
            completeRows(supabase.from('return_request_items').select('id,request_item_id,unit,qty_reported,reported_condition', { count: 'exact' }).eq('return_request_id', result.data.id).order('id'), signal),
        ]);

        if (!record || !items.length) throw new Error('Incomplete return');

        // INFO after every reported line and its booking context are available.
        console.log(`[INFO] staff_returns.detail_completed lines=${items.length}`);

        return response.json({ report: { ...result.data, items }, record });
    } catch {
        // ERROR for missing related data; do not let staff inspect a partial report.
        console.error('[ERROR] staff_returns.detail_failed nextAction=retry');

        return response.status(503).json({ error: { code: 'RETURNS_UNAVAILABLE', message: 'Unable to load the return report. Try again.' } });
    }
}

module.exports = { listStaffRecords, getStaffRecord, listStaffReturns, getStaffReturn, applySnapshot };
