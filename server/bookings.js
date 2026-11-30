const express = require('express');

const { createAuthenticationMiddleware, requireRoles } = require('./auth');

const { getPickupInstructions } = require('./pickup');

const requestColumns = 'id,request_no,requester_snapshot,subject,purpose,borrow_date,return_date,status,staff_notes,denial_reason,created_at,updated_at';

const lineColumns = 'id,request_id,item_id,item_name,item_type,unit,quantity_scale,qty_requested,qty_approved,item:items(available,is_active,category:categories(name,is_active))';

const decisionErrors = {
    BOOKING_FORBIDDEN: [403, 'Your account cannot review bookings.'],
    BOOKING_NOT_FOUND: [404, 'This booking no longer exists.'],
    BOOKING_CONFLICT: [409, 'This booking has changed. Refresh bookings before reviewing it again.'],
    BOOKING_STOCK_CHANGED: [409, 'Stock has changed or an item is inactive. Refresh bookings and check allocations.'],
    BOOKING_INVALID: [400, 'Check the decision and item quantities.'],
    BOOKING_REASON_REQUIRED: [400, 'Enter a reason for disapproval.'],
    BOOKING_ALLOCATION_REQUIRED: [400, 'Allocate at least one item before approving.'],
};

const submissionErrors = {
    BOOKING_FORBIDDEN: [403, 'Only active student accounts can submit booking requests.'],
    BOOKING_INVALID: [400, 'The request could not be read. Reload the page and try again.'],
    BOOKING_DETAILS_INVALID: [400, 'Enter a subject and purpose.'],
    BOOKING_DATES_INVALID: [400, 'Choose a borrowing date from today onward and a return date on or after it.'],
    BOOKING_ITEMS_INVALID: [400, 'Check your items: each needs a valid quantity and may only appear once.'],
    BOOKING_ITEM_UNAVAILABLE: [409, 'An item is no longer available. Reload the page to update your request.'],
    BOOKING_STOCK_EXCEEDED: [409, 'An item no longer has enough stock. Reload the page and lower the quantity.'],
    BOOKING_SUBMISSION_CONFLICT: [409, 'This submission key was already used for a different request. Keep the same key for an unchanged retry; use a new key for a new draft.'],
};

const submissionStatuses = {
    pending: 'Pending', approved: 'Approved', ready: 'Ready for pickup', denied: 'Disapproved',
    cancelled: 'Cancelled', claimed: 'Claimed', return_pending: 'Return pending', closed: 'Closed',
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function validCalendarDate(value) {
    if (typeof value !== 'string' || !datePattern.test(value) || value.startsWith('0000')) return false;

    const date = new Date(`${value}T12:00:00Z`);

    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function currentSemesterStart() {
    const parts = new Intl.DateTimeFormat('en-US', {
        year: 'numeric', month: 'numeric', timeZone: 'Asia/Manila',
    }).formatToParts(new Date());
    const year = parts.find((part) => part.type === 'year').value;
    const month = Number(parts.find((part) => part.type === 'month').value);
    const startMonth = month >= 8 ? 8 : month >= 6 ? 6 : 1;

    return `${year}-${String(startMonth).padStart(2, '0')}-01T00:00:00+08:00`;
}

function escapeLikeValue(value) {
    return value.replace(/[\\%_*]/g, '\\$&');
}

// Shape checks only; the database function owns the authoritative rules.
function validSubmission(body) {
    const { submissionKey, subject, purpose, borrowDate, returnDate, items } = body || {};

    return typeof submissionKey === 'string' && uuidPattern.test(submissionKey)
        && typeof subject === 'string' && subject.length <= 200
        && typeof purpose === 'string' && purpose.length <= 2000
        && validCalendarDate(borrowDate) && validCalendarDate(returnDate)
        && Array.isArray(items) && items.length >= 1 && items.length <= 100
        && items.every((item) => item && typeof item.inventoryId === 'string' && uuidPattern.test(item.inventoryId)
            && Number.isSafeInteger(item.quantity) && item.quantity > 0);
}

function createBookingsRouter(authenticate = createAuthenticationMiddleware()) {
    const router = express.Router();

    router.use('/admin/bookings', authenticate, requireRoles('admin', 'lab_aid'));

    router.use('/bookings', authenticate, requireRoles('student'));

    router.post('/bookings', async (request, response) => {
        if (!validSubmission(request.body)) {
            return response.status(400).json({ error: { code: 'BOOKING_INVALID', message: submissionErrors.BOOKING_INVALID[1] } });
        }

        const { submissionKey, subject, purpose, borrowDate, returnDate, items } = request.body;

        // INFO before the atomic RPC; only the line count is logged, never borrower details.
        console.log(`[INFO] bookings.submit_started lines=${items.length}`);

        try {
            const { data, error } = await request.auth.supabase.rpc('submit_booking', {
                p_submission_key: submissionKey,
                p_subject: subject,
                p_purpose: purpose,
                p_borrow_date: borrowDate,
                p_return_date: returnDate,
                p_items: items.map(({ inventoryId, quantity }) => ({ inventoryId, quantity })),
            }).abortSignal(AbortSignal.timeout(15000));

            if (error) {
                const known = submissionErrors[error.message];

                if (!known) throw new Error('Submission unavailable');

                // WARN for a rejected submission; nothing was saved and the student can correct it.
                console.warn(`[WARN] bookings.submit_rejected code=${error.message} nextAction=correct`);

                return response.status(known[0]).json({ error: { code: error.message, message: known[1] } });
            }

            if (!data || typeof data.reference !== 'string' || !uuidPattern.test(data.id)
                || !Object.hasOwn(submissionStatuses, data.status) || typeof data.replayed !== 'boolean'
                || typeof data.createdAt !== 'string' || !Number.isFinite(Date.parse(data.createdAt))
                || (!data.replayed && data.status !== 'pending')) throw new Error('Unexpected result');

            // INFO only after the database commits the header and lines.
            console.log(`[INFO] bookings.submit_completed replayed=${Boolean(data.replayed)} notification=${data.replayed ? 'unchanged' : 'queued'}`);

            return response.status(data.replayed ? 200 : 201).json({
                id: data.id, reference: data.reference, status: submissionStatuses[data.status], createdAt: data.createdAt,
            });
        } catch {
            // ERROR for uncertain outcomes; retrying with the same submission key cannot save twice.
            console.error('[ERROR] bookings.submit_failed nextAction=retry_same_key');

            return response.status(503).json({ error: { code: 'SUBMISSION_UNAVAILABLE', message: 'Unable to confirm your request was saved. Try submitting again; it will not be saved twice.' } });
        }
    });

    router.get('/bookings', async (request, response) => {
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
    });

    router.get('/bookings/summary', async (request, response) => {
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
            const countItems = (overdueOnly) => {
                let query = request.auth.supabase.from('request_items')
                    .select('id,request:requests!inner(requester_id,status,return_date)', { count: 'exact', head: true })
                    .eq('request.requester_id', userId)
                    .eq('request.status', 'claimed');

                if (overdueOnly) query = query.lt('request.return_date', today);

                return query.abortSignal(signal);
            };

            const [pending, ready, borrowed, overdue] = await Promise.all([
                countRequests('pending'),
                countRequests('ready'),
                countItems(false),
                countItems(true),
            ]);
            const results = [pending, ready, borrowed, overdue];
            if (results.some((result) => result.error || !Number.isSafeInteger(result.count) || result.count < 0)) {
                throw new Error('Summary unavailable');
            }

            console.log('[INFO] bookings.student_summary_completed');

            return response.json({
                pendingRequests: pending.count,
                readyRequests: ready.count,
                borrowedItems: borrowed.count,
                overdueItems: overdue.count,
            });
        } catch {
            console.error('[ERROR] bookings.student_summary_failed nextAction=retry');

            return response.status(503).json({
                error: { code: 'BOOKINGS_UNAVAILABLE', message: 'Unable to load your request summary. Please try again.' },
            });
        }
    });

    router.get('/bookings/history', async (request, response) => {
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
    });

    router.get('/bookings/:id', async (request, response) => {
        if (!uuidPattern.test(request.params.id) || Object.keys(request.query).length) {
            return response.status(400).json({ error: { code: 'BOOKING_INVALID', message: 'Use a valid request ID without query parameters.' } });
        }

        // INFO before looking up an owned receipt; IDs and borrower data are omitted.
        console.log('[INFO] bookings.student_detail_started');

        try {
            const signal = AbortSignal.timeout(10000);

            const { data, error } = await request.auth.supabase.from('requests')
                .select(requestColumns).eq('id', request.params.id)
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

            return response.json({ request: {
                ...data,
                items: lines.data,
                pickup_instructions: data.status === 'ready' ? getPickupInstructions() : null,
            } });
        } catch {
            // ERROR for failed or truncated reads; never return a partial receipt.
            console.error('[ERROR] bookings.student_detail_failed nextAction=retry');

            return response.status(503).json({ error: { code: 'BOOKINGS_UNAVAILABLE', message: 'Unable to load your request. Please try again.' } });
        }
    });

    router.get('/admin/bookings', async (request, response) => {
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
    });

    router.get('/admin/bookings/:id', async (request, response) => {
        if (!uuidPattern.test(request.params.id) || Object.keys(request.query).length) {
            return response.status(400).json({ error: { code: 'BOOKING_INVALID', message: 'Use a valid request ID without query parameters.' } });
        }

        // INFO before reading a single staff booking detail.
        console.log('[INFO] bookings.admin_detail_started');

        try {
            const signal = AbortSignal.timeout(15000);

            const { data, error } = await request.auth.supabase.from('requests')
                .select(requestColumns)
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

            return response.json({ booking: { ...data, lines } });
        } catch {
            console.error('[ERROR] bookings.admin_detail_failed nextAction=retry');

            return response.status(503).json({ error: { code: 'BOOKINGS_UNAVAILABLE', message: 'Unable to load booking details. Please try again.' } });
        }
    });

    router.post('/admin/bookings/:id/decision', async (request, response) => {
        const { action, updatedAt, allocations, staffNotes = '', denialReason = '' } = request.body || {};

        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

        const validAllocations = Array.isArray(allocations) && allocations.length <= 1000
            && allocations.every((line) => line && uuid.test(line.id) && Number.isSafeInteger(line.quantity) && line.quantity >= 0);

        if (!uuid.test(request.params.id) || !['approved', 'denied', 'ready'].includes(action)
            || typeof updatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(updatedAt) || !Number.isFinite(Date.parse(updatedAt))
            || typeof staffNotes !== 'string' || staffNotes.length > 2000
            || typeof denialReason !== 'string' || denialReason.length > 2000
            || (action === 'approved' && !validAllocations)) {
            return response.status(400).json({ error: { code: 'BOOKING_INVALID', message: 'Check the decision and item quantities.' } });
        }

        // INFO before the atomic RPC; action is a validated status, never free-form user content.
        console.log(`[INFO] bookings.decision_started action=${action}`);

        try {
            const { error } = await request.auth.supabase.rpc('review_booking', {
                p_request_id: request.params.id,
                p_expected_updated_at: updatedAt,
                p_action: action,
                p_allocations: action === 'approved' ? allocations : [],
                p_staff_notes: staffNotes,
                p_denial_reason: denialReason,
            }).abortSignal(AbortSignal.timeout(15000));

            if (error) {
                const known = decisionErrors[error.message];

                if (!known) throw new Error('Decision unavailable');

                // WARN for a rejected decision; caller must refresh or correct its input.
                console.warn(`[WARN] bookings.decision_rejected code=${error.message} nextAction=refresh_or_correct`);

                return response.status(known[0]).json({ error: { code: error.message, message: known[1] } });
            }

            // INFO only after the database commits the decision and stock changes.
            console.log(`[INFO] bookings.decision_completed action=${action} notification=queued`);

            return response.status(204).end();
        } catch {
            // ERROR for uncertain upstream outcomes; refreshing is required before retrying.
            console.error('[ERROR] bookings.decision_failed nextAction=refresh_before_retry');

            return response.status(503).json({ error: { code: 'DECISION_UNAVAILABLE', message: 'Unable to confirm the decision. Refresh bookings before trying again.' } });
        }
    });

    return router;
}

module.exports = { createBookingsRouter };
