const { getPickupInstructions } = require('../pickup');

const { uuidPattern } = require('../contracts/validation');

const { submissionStatuses } = require('./contracts');

const requestColumns = 'id,request_no,requester_id,subject,purpose,borrow_date,return_date,status,staff_notes,denial_reason,created_at,updated_at,cancellation_kind,cancellation_reason,cancelled_at,cancelled_by';

const itemColumns = 'id,item_id,item_name,item_type,unit,quantity_scale,qty_requested,qty_approved,aid_remark';

const fulfillmentColumns = 'request_item_id,is_returnable,qty_issued,qty_returned_good,qty_returned_damaged,qty_loss_resolved,qty_outstanding,issued_at,issued_by';

async function completeRows(query, signal, maximum = 100) {
    const result = await query.range(0, maximum - 1).abortSignal(signal);

    if (result.error || !Array.isArray(result.data) || !Number.isSafeInteger(result.count)
        || result.count !== result.data.length) {
        throw new Error('Incomplete activity data');
    }

    return result.data;
}

async function loadActivity(supabase, booking, signal, includeHistory = false) {
    if (!['claimed', 'return_pending', 'closed'].includes(booking.status)) return null;

    const [fulfillments, usages, inspectionResult, receivedResult] = await Promise.all([
        completeRows(supabase.from('request_fulfillments').select(fulfillmentColumns, { count: 'exact' }).eq('request_id', booking.id), signal),
        completeRows(supabase.from('chemical_usage_records').select('id,request_item_id,active_revision_id', { count: 'exact' }).eq('request_id', booking.id), signal),
        supabase.from('return_inspections').select(
            'id,created_at,inspected_by,notes,return_request:return_requests!inner(request_id,return_no),items:return_inspection_items(return_item_id,unit,qty_good,qty_damaged,qty_not_received,notes)',
            { count: 'exact' },
        ).eq('return_request.request_id', booking.id).order('created_at', { ascending: false }).order('id')
            .range(0, includeHistory ? 49 : 0).abortSignal(signal),
        supabase.from('return_inspections').select(
            'created_at,return_request:return_requests!inner(request_id),received:return_inspection_items!inner()',
        ).eq('return_request.request_id', booking.id)
            .or('qty_good.gt.0,qty_damaged.gt.0', { referencedTable: 'received' })
            .order('created_at', { ascending: false }).order('id').limit(1).abortSignal(signal),
    ]);

    if (inspectionResult.error || !Array.isArray(inspectionResult.data) || !Number.isSafeInteger(inspectionResult.count)
        || inspectionResult.data.length !== Math.min(inspectionResult.count, includeHistory ? 50 : 1)) {
        throw new Error('Incomplete inspection history');
    }

    if (receivedResult.error || !Array.isArray(receivedResult.data)) throw new Error('Return date unavailable');

    const revisionIds = usages.map((usage) => usage.active_revision_id).filter(Boolean);

    const revisions = revisionIds.length
        ? await completeRows(supabase.from('chemical_usage_revisions').select('id,usage_id,used,discarded', { count: 'exact' }).in('id', revisionIds), signal)
        : [];

    if (revisions.length !== revisionIds.length) throw new Error('Incomplete chemical history');

    return {
        fulfillments,
        chemicalUsages: usages.map((usage) => ({ ...usage, revision: revisions.find((revision) => revision.id === usage.active_revision_id) ?? null })),
        inspections: inspectionResult.data,
        historyTruncated: includeHistory && inspectionResult.count > 50,
        latestInspectionAt: inspectionResult.data[0]?.created_at ?? null,
        latestReturnAt: receivedResult.data[0]?.created_at ?? null,
    };
}

function ownRequest(booking, userId) {
    const { requester_id: owner, cancelled_by: cancelledBy, matched_items: matches, ...safe } = booking;

    if (owner !== userId) throw new Error('Unexpected activity owner');

    return { ...safe, cancelled_by_owner: cancelledBy === userId };
}

async function listStudentActivity(request, response) {
    const { page: pageText = '1', limit: limitText = '4', status = 'all', dateRange = 'semester', search = '' } = request.query;

    const page = Number(pageText);

    const limit = Number(limitText);

    if (Object.keys(request.query).some((key) => !['page', 'limit', 'status', 'dateRange', 'search'].includes(key))
        || typeof pageText !== 'string' || !/^\d+$/.test(pageText) || !Number.isSafeInteger(page) || page < 1 || page > 10000
        || typeof limitText !== 'string' || !/^\d+$/.test(limitText) || !Number.isSafeInteger(limit) || limit < 1 || limit > 20
        || typeof status !== 'string' || (status !== 'all' && !Object.hasOwn(submissionStatuses, status))
        || typeof dateRange !== 'string' || !['semester', 'all'].includes(dateRange)
        || typeof search !== 'string' || search.length > 100) {
        return response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Check the request filters or page number.' } });
    }

    console.log(`[INFO] bookings.activity_started page=${page}`);

    try {
        const signal = AbortSignal.timeout(15000);

        const supabase = request.auth.supabase;

        const searchText = search.trim();

        let query = supabase.from('requests').select(
            requestColumns + (searchText ? ',matched_items:request_items!request_items_request_id_fkey()' : ''),
            { count: 'exact' },
        ).eq('requester_id', request.auth.user.id);

        if (status !== 'all') query = query.eq('status', status);

        if (dateRange === 'semester') {
            const parts = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'numeric', timeZone: 'Asia/Manila' }).formatToParts(new Date());

            const year = parts.find((part) => part.type === 'year').value;

            const month = Number(parts.find((part) => part.type === 'month').value);

            query = query.gte('created_at', `${year}-${month >= 8 ? '08' : month >= 6 ? '06' : '01'}-01T00:00:00+08:00`);
        }

        if (searchText) {
            // Filter with an empty embed, then fetch every item of each matching request separately.
            const pattern = `%${searchText.replace(/[\\%_*]/g, (character) => `\\${character}`)}%`;

            const quotedPattern = pattern.replaceAll('\\', '\\\\').replaceAll('"', '\\"');

            query = query.ilike('matched_items.item_name', pattern)
                .or(`request_no.ilike."${quotedPattern}",matched_items.not.is.null`);
        }

        const result = await query.order('created_at', { ascending: false }).order('id')
            .range((page - 1) * limit, page * limit - 1).abortSignal(signal);

        if (result.error || !Array.isArray(result.data) || !Number.isSafeInteger(result.count)) throw new Error('Activity unavailable');

        const requests = await Promise.all(result.data.map(async (booking) => {
            const safe = ownRequest(booking, request.auth.user.id);

            const [items, activity] = await Promise.all([
                completeRows(supabase.from('request_items').select(itemColumns, { count: 'exact' }).eq('request_id', booking.id).order('id'), signal),
                loadActivity(supabase, booking, signal),
            ]);

            return { ...safe, items, activity };
        }));

        console.log(`[INFO] bookings.activity_completed count=${requests.length}`);

        return response.json({ requests, total: result.count, page, limit });
    } catch {
        console.error('[ERROR] bookings.activity_failed nextAction=retry');

        return response.status(503).json({ error: { code: 'BOOKINGS_UNAVAILABLE', message: 'Unable to load your requests. Try again.' } });
    }
}

async function getStudentActivity(request, response) {
    if (!uuidPattern.test(request.params.id) || Object.keys(request.query).length) {
        return response.status(400).json({ error: { code: 'BOOKING_INVALID', message: 'Use a valid request link.' } });
    }

    try {
        const signal = AbortSignal.timeout(15000);

        const supabase = request.auth.supabase;

        const result = await supabase.from('requests').select(requestColumns).eq('id', request.params.id)
            .eq('requester_id', request.auth.user.id).maybeSingle().abortSignal(signal);

        if (result.error) throw new Error('Activity unavailable');

        if (!result.data) return response.status(404).json({ error: { code: 'BOOKING_NOT_FOUND', message: 'Request not found.' } });

        const booking = ownRequest(result.data, request.auth.user.id);

        const [items, activity] = await Promise.all([
            completeRows(supabase.from('request_items').select(itemColumns, { count: 'exact' }).eq('request_id', booking.id).order('id'), signal),
            loadActivity(supabase, booking, signal, true),
        ]);

        return response.json({ request: { ...booking, items, activity, pickup_instructions: booking.status === 'ready' ? getPickupInstructions() : null } });
    } catch {
        console.error('[ERROR] bookings.activity_detail_failed nextAction=retry');

        return response.status(503).json({ error: { code: 'BOOKINGS_UNAVAILABLE', message: 'Unable to load request activity. Try again.' } });
    }
}

module.exports = { listStudentActivity, getStudentActivity, loadActivity, completeRows, requestColumns, itemColumns };
