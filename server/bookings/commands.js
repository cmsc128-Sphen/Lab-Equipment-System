const { uuidPattern } = require('../contracts/validation');

const { mutationContracts } = require('../contracts/mutations');

const { validSubmission, validDecision } = require('./validation');

const { decisionErrors, submissionErrors, submissionStatuses } = require('./contracts');

async function submitBooking(request, response) {
    if (!validSubmission(request.body)) {
        return response.status(400).json({ error: { code: 'BOOKING_INVALID', message: submissionErrors.BOOKING_INVALID[1] } });
    }

    const { submissionKey, subject, purpose, borrowDate, returnDate, items } = request.body;

    // INFO before the atomic RPC; only the line count is logged, never borrower details.
    console.log(`[INFO] bookings.submit_started lines=${items.length}`);

    try {
        const { data, error } = await request.auth.supabase.rpc(mutationContracts.submitBooking.rpc, {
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
}

async function reviewBooking(request, response) {
    const { action, updatedAt, allocations, staffNotes = '', denialReason = '' } = request.body || {};

    if (!validDecision(request.params.id, request.body)) {
        return response.status(400).json({ error: { code: 'BOOKING_INVALID', message: 'Check the decision and item quantities.' } });
    }

    // INFO before the atomic RPC; action is a validated status, never free-form user content.
    console.log(`[INFO] bookings.decision_started action=${action}`);

    try {
        const { error } = await request.auth.supabase.rpc(mutationContracts.reviewBooking.rpc, {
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
}

module.exports = { submitBooking, reviewBooking };
