const { uuidPattern, validTimestamp } = require('../contracts/validation');

const { mutationContracts } = require('../contracts/mutations');

const { validSubmission, validRevision, validDecision, validPickup, validCancellation } = require('./validation');

const { decisionErrors, submissionErrors, revisionErrors, cancellationErrors, lifecycleErrors, submissionStatuses } = require('./contracts');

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

async function reviseBooking(request, response) {
    const { id } = request.params;

    if (!validRevision(id, request.body)) {
        return response.status(400).json({ error: { code: 'BOOKING_INVALID', message: revisionErrors.BOOKING_INVALID[1] } });
    }

    const { operationId, expectedUpdatedAt, subject, purpose, borrowDate, returnDate, items } = request.body;

    console.log(`[INFO] bookings.revise_started lines=${items.length}`);

    try {
        const { data, error } = await request.auth.supabase.rpc(mutationContracts.reviseBooking.rpc, {
            p_request_id: id,
            p_operation_id: operationId,
            p_expected_updated_at: expectedUpdatedAt,
            p_subject: subject,
            p_purpose: purpose,
            p_borrow_date: borrowDate,
            p_return_date: returnDate,
            p_items: items.map(({ inventoryId, quantity }) => ({ inventoryId, quantity })),
        }).abortSignal(AbortSignal.timeout(15000));

        if (error) {
            if (!Object.hasOwn(revisionErrors, error.message)) throw new Error('Revision unavailable');

            const [status, message] = revisionErrors[error.message];

            console.warn(`[WARN] bookings.revise_rejected code=${error.message} nextAction=refresh_or_correct`);

            return response.status(status).json({ error: { code: error.message, message } });
        }

        if (!data || typeof data.id !== 'string' || !uuidPattern.test(data.id) || data.id.toLowerCase() !== id.toLowerCase()
            || typeof data.reference !== 'string' || !Object.hasOwn(submissionStatuses, data.status)
            || typeof data.replayed !== 'boolean' || !validTimestamp(data.updatedAt)
            || !Number.isInteger(data.revision) || data.revision < 1
            || (!data.replayed && data.status !== 'pending')) throw new Error('Unexpected result');

        console.log(`[INFO] bookings.revise_completed replayed=${data.replayed}`);

        return response.status(200).json({
            id: data.id, reference: data.reference, status: submissionStatuses[data.status],
            updatedAt: data.updatedAt, revision: data.revision, replayed: data.replayed,
        });
    } catch {
        // An uncertain response keeps the original operation available for a deliberate replay.
        console.error('[ERROR] bookings.revise_failed nextAction=retry_same_payload');

        return response.status(503).json({ error: { code: 'REVISION_UNAVAILABLE', message: "We couldn't confirm your changes were saved. Check again; they won't be saved twice." } });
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

async function pickupBooking(request, response) {
    const { id } = request.params

    if (!validPickup(id, request.body)) {
        return response.status(400).json({ error: { code: 'LIFECYCLE_INVALID', message: lifecycleErrors.LIFECYCLE_INVALID[1] } })
    }

    const { operationId, expectedUpdatedAt, items, notes = '' } = request.body

    try {
        const { data, error } = await request.auth.supabase.rpc(mutationContracts.checkoutBooking.rpc, {
            p_request_id: id,
            p_operation_id: operationId,
            p_expected_updated_at: expectedUpdatedAt,
            p_items: items.map(({ requestItemId, quantity }) => ({ requestItemId, quantity })),
            p_notes: notes,
        }).abortSignal(AbortSignal.timeout(15000))

        if (error) {
            const known = lifecycleErrors[error.message]
            if (!known) throw new Error('Pickup unavailable')
            return response.status(known[0]).json({ error: { code: error.message, message: known[1] } })
        }

        if (!data || typeof data.requestId !== 'string' || data.requestId.toLowerCase() !== id.toLowerCase()
            || typeof data.reference !== 'string' || typeof data.status !== 'string'
            || !Object.hasOwn(submissionStatuses, data.status)
            || typeof data.operationId !== 'string' || data.operationId !== operationId
            || !validTimestamp(data.updatedAt) || typeof data.replayed !== 'boolean') {
            throw new Error('Unexpected pickup result')
        }

        return response.status(200).json({
            ok: true,
            result: {
                requestId: data.requestId,
                reference: data.reference,
                status: submissionStatuses[data.status],
                operationId: data.operationId,
                updatedAt: data.updatedAt,
                replayed: data.replayed,
            },
        })
    } catch {
        return response.status(503).json({
            error: { code: 'PICKUP_UNCERTAIN', message: 'Unable to confirm pickup was saved. Retry with the original operation and payload; it will not issue stock twice.' },
        })
    }
}

async function cancelBooking(request, response, { staff }) {
    const { id } = request.params;

    if (!validCancellation(id, request.body, { staff })) {
        return response.status(400).json({ error: { code: 'BOOKING_INVALID', message: cancellationErrors.BOOKING_INVALID[1] } });
    }

    const { expectedUpdatedAt, reason = null } = request.body;

    const action = staff ? request.body.action : 'cancel';

    console.log(`[INFO] bookings.cancel_started action=${action}`);

    try {
        const { data, error } = await request.auth.supabase.rpc(mutationContracts.cancelBooking.rpc, {
            p_request_id: id,
            p_expected_updated_at: expectedUpdatedAt,
            p_action: action,
            p_reason: reason,
        }).abortSignal(AbortSignal.timeout(15000));

        if (error) {
            if (!Object.hasOwn(cancellationErrors, error.message)) throw new Error('Cancellation unavailable');

            const [status, message] = cancellationErrors[error.message];

            console.warn(`[WARN] bookings.cancel_rejected code=${error.message} nextAction=refresh_or_correct`);

            return response.status(status).json({ error: { code: error.message, message } });
        }

        if (!data || typeof data.id !== 'string' || data.id.toLowerCase() !== id.toLowerCase()
            || typeof data.reference !== 'string' || data.status !== 'cancelled'
            || !['cancelled', 'expired'].includes(data.kind) || !validTimestamp(data.updatedAt)
            || !Number.isSafeInteger(data.released) || data.released < 0) throw new Error('Unexpected result');

        return response.status(200).json({
            id: data.id, reference: data.reference, status: submissionStatuses.cancelled,
            kind: data.kind, updatedAt: data.updatedAt, released: data.released,
        });
    } catch {
        console.error('[ERROR] bookings.cancel_failed nextAction=refresh_before_retry');

        return response.status(503).json({ error: {
            code: 'CANCEL_UNAVAILABLE',
            message: "We couldn't confirm the cancellation. Refresh to see the current status before trying again.",
        } });
    }
}

function cancelOwnBooking(request, response) {
    return cancelBooking(request, response, { staff: false });
}

function cancelStaffBooking(request, response) {
    return cancelBooking(request, response, { staff: true });
}

module.exports = { submitBooking, reviseBooking, reviewBooking, pickupBooking, cancelOwnBooking, cancelStaffBooking };
