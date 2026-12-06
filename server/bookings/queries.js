const { getPickupInstructions } = require('../pickup');

const { uuidPattern, timeZone } = require('../contracts/validation');

const { submissionStatuses } = require('./contracts');

const requestColumns = 'id,request_no,requester_snapshot,subject,purpose,borrow_date,return_date,status,staff_notes,denial_reason,created_at,updated_at,cancellation_kind,cancellation_reason,cancelled_at';

const lineColumns = 'id,request_id,item_id,item_name,item_type,unit,quantity_scale,qty_requested,qty_approved,item:items(available,is_active,is_rationed,ration_limit,ration_note,category:categories(name,is_active))';

function currentSemesterStart() {
    const parts = new Intl.DateTimeFormat('en-US', {
        year: 'numeric', month: 'numeric', timeZone,
    }).formatToParts(new Date());
    const year = parts.find((part) => part.type === 'year').value;
    const month = Number(parts.find((part) => part.type === 'month').value);
    const startMonth = month >= 8 ? 8 : month >= 6 ? 6 : 1;

    return `${year}-${String(startMonth).padStart(2, '0')}-01T00:00:00+08:00`;
}

function escapeLikeValue(value) {
    return value.replace(/[\\%_*]/g, '\\$&');
}

async function listStudentBookings(request, response) {
    const pageText = request.query.page ?? '1';

    const page = Number(pageText);

    if (typeof pageText !== 'string' || !/^\d+$/.test(pageText)
        || !Number.isSafeInteger(page) || page < 1 || page > 10000
        || Object.keys(request.query).some((key) => key !== 'page')) {
        return response.status(400).json({ error: { code: 'INVALID_PAGE', message: 'Use page 1–10000.' } });
    }

    // INFO before an owner-scoped query; only pagination is logged.
    console.log(`[INFO] bookings.student_list_started page=${page}`);

    try {
        const { data, count, error } = await request.auth.supabase.from('requests')
            .select(requestColumns, { count: 'exact' }).eq('requester_id', request.auth.user.id)
            .order('created_at', { ascending: false }).order('id')
            .range((page - 1) * 20, page * 20 - 1).abortSignal(AbortSignal.timeout(10000));

        if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count < 0) throw new Error('History unavailable');

        // INFO after the student's page is loaded; an empty result is valid.
        console.log(`[INFO] bookings.student_list_completed count=${data.length} total=${count}`);

        return response.json({ requests: data, total: count, page, limit: 20, truncated: page * 20 < count });
    } catch {
        // ERROR on upstream failure; no borrower or provider details are exposed.
        console.error('[ERROR] bookings.student_list_failed nextAction=retry');

        return response.status(503).json({ error: { code: 'BOOKINGS_UNAVAILABLE', message: 'Unable to load your requests. Please try again.' } });
    }
}

async function getStudentSummary(request, response) {
    const userId = request.auth.user.id;
    const today = new Intl.DateTimeFormat('en-CA', {
        year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Manila',
    }).format(new Date());

    console.log('[INFO] bookings.student_summary_started');

    try {
        const signal = AbortSignal.timeout(10000);
        const countRequests = (status) => request.auth.supabase.from('requests')
            .select('id', { count: 'exact', head: true })
            .eq('requester_id', userId)
            .eq('status', status)
            .abortSignal(signal);
        const [pending, ready] = await Promise.all([countRequests('pending'), countRequests('ready')]);

        if ([pending, ready].some((result) => result.error || !Number.isSafeInteger(result.count) || result.count < 0)) {
            throw new Error('Summary unavailable');
        }

        let borrowedItems = 0;

        let overdueItems = 0;

        let total = null;

        // Count physical reusable pieces still outstanding, including partial handovers.
        for (let offset = 0; total === null || offset < total; offset += 200) {
            const result = await request.auth.supabase.from('request_fulfillments')
                .select('request_item_id,qty_outstanding,request:requests!inner(requester_id,status,return_date)', { count: 'exact' })
                .eq('request.requester_id', userId).in('request.status', ['claimed', 'return_pending'])
                .eq('is_returnable', true).gt('qty_outstanding', 0)
                .order('request_item_id').range(offset, offset + 199).abortSignal(signal);

            if (result.error || !Array.isArray(result.data) || !Number.isSafeInteger(result.count)
                || (total !== null && result.count !== total)
                || result.data.length !== Math.min(200, Math.max(0, result.count - offset))) throw new Error('Incomplete summary');

            total = result.count;

            for (const line of result.data) {
                if (!Number.isSafeInteger(line.qty_outstanding) || line.qty_outstanding <= 0 || line.qty_outstanding % 100 !== 0
                    || line.request?.requester_id !== userId || !['claimed', 'return_pending'].includes(line.request.status)
                    || !/^\d{4}-\d{2}-\d{2}$/.test(line.request.return_date)) throw new Error('Invalid outstanding quantity');

                const pieces = line.qty_outstanding / 100;

                borrowedItems += pieces;

                if (line.request.return_date < today) overdueItems += pieces;
            }

            if (!Number.isSafeInteger(borrowedItems) || !Number.isSafeInteger(overdueItems)) throw new Error('Summary exceeds supported range');
        }

        console.log('[INFO] bookings.student_summary_completed');

        return response.json({
            pendingRequests: pending.count,
            readyRequests: ready.count,
            borrowedItems,
            overdueItems,
        });
    } catch {
        console.error('[ERROR] bookings.student_summary_failed nextAction=retry');

        return response.status(503).json({
            error: { code: 'BOOKINGS_UNAVAILABLE', message: 'Unable to load your request summary. Please try again.' },
        });
    }
}

async function listStudentHistory(request, response) {
    const {
        page: pageText = '1',
        limit: limitText = '4',
        status = 'all',
        dateRange = 'semester',
        search = '',
    } = request.query;
    const allowedQueryKeys = new Set(['page', 'limit', 'status', 'dateRange', 'search']);
    const page = Number(pageText);
    const limit = Number(limitText);
    const validDateRange = dateRange === 'semester' || dateRange === 'all';

    if (Object.keys(request.query).some((key) => !allowedQueryKeys.has(key))
        || typeof pageText !== 'string' || !/^\d+$/.test(pageText) || !Number.isSafeInteger(page) || page < 1 || page > 10000
        || typeof limitText !== 'string' || !/^\d+$/.test(limitText) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100
        || typeof status !== 'string' || (status !== 'all' && !Object.hasOwn(submissionStatuses, status))
        || typeof dateRange !== 'string' || !validDateRange
        || typeof search !== 'string' || search.length > 100) {
        return response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Check the request history filters or page number.' } });
    }

    console.log(`[INFO] bookings.student_history_started page=${page}`);

    try {
        let query = request.auth.supabase.from('request_items')
            .select(
                'id,item_name,unit,quantity_scale,qty_requested,qty_approved,aid_remark,created_at,request:requests!inner(id,request_no,subject,purpose,borrow_date,return_date,status,staff_notes,denial_reason,created_at,requester_id)',
                { count: 'exact' },
            )
            .eq('request.requester_id', request.auth.user.id)
            .order('created_at', { ascending: false })
            .order('id')
            .range((page - 1) * limit, page * limit - 1);

        if (status !== 'all') query = query.eq('request.status', status);
        if (dateRange === 'semester') query = query.gte('request.created_at', currentSemesterStart());

        const searchText = search.trim();
        if (searchText) {
            const pattern = `%${escapeLikeValue(searchText)}%`;
            query = /^REQ-/i.test(searchText)
                ? query.ilike('request.request_no', pattern)
                : query.ilike('item_name', pattern);
        }

        const { data, count, error } = await query.abortSignal(AbortSignal.timeout(10000));
        if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count < 0
            || data.some((row) => !row || typeof row.id !== 'string'
                || typeof row.item_name !== 'string' || !row.request
                || row.request.requester_id !== request.auth.user.id)) {
            throw new Error('History unavailable');
        }

        const records = data.map(({ request: savedRequest, ...item }) => ({
            item,
            request: {
                id: savedRequest.id,
                request_no: savedRequest.request_no,
                subject: savedRequest.subject,
                purpose: savedRequest.purpose,
                borrow_date: savedRequest.borrow_date,
                return_date: savedRequest.return_date,
                status: savedRequest.status,
                staff_notes: savedRequest.staff_notes,
                denial_reason: savedRequest.denial_reason,
                created_at: savedRequest.created_at,
            },
        }));

        console.log(`[INFO] bookings.student_history_completed count=${records.length} total=${count}`);

        return response.json({ records, total: count, page, limit });
    } catch {
        console.error('[ERROR] bookings.student_history_failed nextAction=retry');

        return response.status(503).json({ error: { code: 'BOOKINGS_UNAVAILABLE', message: 'Unable to load your borrowing history. Please try again.' } });
    }
}

async function getStudentBooking(request, response) {
    if (!uuidPattern.test(request.params.id) || Object.keys(request.query).length) {
        return response.status(400).json({ error: { code: 'BOOKING_INVALID', message: 'Use a valid request ID without query parameters.' } });
    }

    // INFO before looking up an owned receipt; IDs and borrower data are omitted.
    console.log('[INFO] bookings.student_detail_started');

    try {
        const signal = AbortSignal.timeout(10000);

        const { data, error } = await request.auth.supabase.from('requests')
            .select(`${requestColumns},cancelled_by`).eq('id', request.params.id)
            .eq('requester_id', request.auth.user.id).maybeSingle().abortSignal(signal);

        if (error) throw new Error('Receipt unavailable');

        if (!data) {
            // INFO for missing or other-owner records; both deliberately return the same 404.
            console.log('[INFO] bookings.student_detail_not_found');

            return response.status(404).json({ error: { code: 'BOOKING_NOT_FOUND', message: 'Request not found.' } });
        }

        const lines = await request.auth.supabase.from('request_items')
            .select('id,item_id,item_code,item_name,item_type,unit,quantity_scale,return_policy,qty_requested,qty_approved,aid_remark', { count: 'exact' })
            .eq('request_id', data.id).order('id').range(0, 999).abortSignal(signal);

        if (lines.error || !Array.isArray(lines.data) || lines.data.length !== lines.count) throw new Error('Incomplete receipt');

        // INFO after the complete saved request and lines have loaded.
        console.log(`[INFO] bookings.student_detail_completed lines=${lines.data.length}`);

        const { cancelled_by: cancelledBy, ...detail } = data;

        return response.json({ request: {
            ...detail,
            cancelled_by_owner: cancelledBy === request.auth.user.id,
            items: lines.data,
            pickup_instructions: data.status === 'ready' ? getPickupInstructions() : null,
        } });
    } catch {
        // ERROR for failed or truncated reads; never return a partial receipt.
        console.error('[ERROR] bookings.student_detail_failed nextAction=retry');

        return response.status(503).json({ error: { code: 'BOOKINGS_UNAVAILABLE', message: 'Unable to load your request. Please try again.' } });
    }
}

async function listStaffBookings(request, response) {
    const {
        page: pageText = '1',
        limit: limitText = '20',
        status = 'all',
        search = '',
        sortBy = 'created_at',
        sortDir = 'desc',
    } = request.query;

    const allowedQueryKeys = new Set(['page', 'limit', 'status', 'search', 'sortBy', 'sortDir']);
    const allowedSortFields = new Set(['created_at', 'borrow_date', 'return_date']);
    const allowedSortDirs = new Set(['asc', 'desc']);
    const page = Number(pageText);
    const limit = Number(limitText);

    if (Object.keys(request.query).some((key) => !allowedQueryKeys.has(key))
        || typeof pageText !== 'string' || !/^\d+$/.test(pageText) || !Number.isSafeInteger(page) || page < 1 || page > 10000
        || typeof limitText !== 'string' || !/^\d+$/.test(limitText) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50
        || typeof status !== 'string' || (status !== 'all' && !Object.hasOwn(submissionStatuses, status))
        || typeof search !== 'string' || search.length > 200
        || typeof sortBy !== 'string' || !allowedSortFields.has(sortBy)
        || typeof sortDir !== 'string' || !allowedSortDirs.has(sortDir)) {
        return response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Check the queue filters, sort order, or page number.' } });
    }

    const trimmedSearch = search.trim();

    // INFO before reading the staff queue; page/filters contain no borrower information.
    console.log(`[INFO] bookings.fetch_started page=${page} limit=${limit} status=${status} sortBy=${sortBy} sortDir=${sortDir}`);

    try {
        const signal = AbortSignal.timeout(20000);

        let query = request.auth.supabase.from('requests')
            .select(requestColumns, { count: 'exact' });

        if (status !== 'all') {
            query = query.eq('status', status);
        }

        if (trimmedSearch) {
            const escaped = trimmedSearch.replace(/[%_\\,()]/g, (ch) => `\\${ch}`);
            query = query.or(
                `request_no.ilike.%${escaped}%,requester_snapshot->>name.ilike.%${escaped}%,requester_snapshot->>id_number.ilike.%${escaped}%`,
            );
        }

        const { data, count, error } = await query
            .order(sortBy, { ascending: sortDir === 'asc' })
            .order('id', { ascending: true })
            .range((page - 1) * limit, page * limit - 1)
            .abortSignal(signal);

        if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count < 0) {
            throw new Error('Queue unavailable');
        }

        // INFO after all rows have loaded, including valid empty queues.
        console.log(`[INFO] bookings.fetch_completed count=${data.length} total=${count}`);

        return response.json({
            bookings: data,
            total: count,
            page,
            limit,
            truncated: page * limit < count,
            sortBy,
            sortDir,
        });
    } catch {
        // ERROR on upstream failure; omit private borrower/provider details and allow retry.
        console.error('[ERROR] bookings.fetch_failed nextAction=retry');

        return response.status(503).json({ error: { code: 'BOOKINGS_UNAVAILABLE', message: 'Unable to load bookings. Please try again.' } });
    }
}

async function getStaffBooking(request, response) {
    if (!uuidPattern.test(request.params.id) || Object.keys(request.query).length) {
        return response.status(400).json({ error: { code: 'BOOKING_INVALID', message: 'Use a valid request ID without query parameters.' } });
    }

    // INFO before reading a single staff booking detail.
    console.log('[INFO] bookings.admin_detail_started');

    try {
        const signal = AbortSignal.timeout(15000);

        const { data, error } = await request.auth.supabase.from('requests')
            .select(`${requestColumns},cancelled_by,requester_id`)
            .eq('id', request.params.id)
            .maybeSingle()
            .abortSignal(signal);

        if (error) throw new Error('Detail unavailable');

        if (!data) {
            return response.status(404).json({ error: { code: 'BOOKING_NOT_FOUND', message: 'This booking no longer exists.' } });
        }

        const lines = [];
        for (let offset = 0; ; offset += 200) {
            const result = await request.auth.supabase.from('request_items')
                .select(lineColumns, { count: 'exact' })
                .eq('request_id', data.id)
                .order('id')
                .range(offset, offset + 199)
                .abortSignal(signal);

            if (result.error || !Array.isArray(result.data) || !Number.isSafeInteger(result.count)) {
                throw new Error('Lines unavailable');
            }

            lines.push(...result.data);

            if (lines.length === result.count) break;
            if (!result.data.length || lines.length > result.count) throw new Error('Lines changed');
        }

        console.log(`[INFO] bookings.admin_detail_completed lines=${lines.length}`);

        const { cancelled_by: cancelledBy, requester_id: requesterId, ...detail } = data;

        return response.json({ booking: { ...detail, cancelled_by_owner: Boolean(cancelledBy) && cancelledBy === requesterId, lines } });
    } catch {
        console.error('[ERROR] bookings.admin_detail_failed nextAction=retry');

        return response.status(503).json({ error: { code: 'BOOKINGS_UNAVAILABLE', message: 'Unable to load booking details. Please try again.' } });
    }
}

module.exports = { listStudentBookings, getStudentSummary, listStudentHistory, getStudentBooking, listStaffBookings, getStaffBooking };
