const { uuidPattern, validTimestamp, isStoredQuantity } = require('../contracts/validation');

function validMissingPage(data, { id, page, limit, at }) {
    return data?.requestId === id && data.page === page && data.limit === limit
        && data.at === at && validTimestamp(data.updatedAt) && typeof data.reference === 'string'
        && Number.isSafeInteger(data.total) && data.total >= 0
        && Array.isArray(data.balances) && data.balances.length <= 100
        && data.balances.every((line) => uuidPattern.test(line.requestItemId) && isStoredQuantity(line.unresolved))
        && Array.isArray(data.incidents) && data.incidents.length === Math.min(limit, Math.max(0, data.total - (page - 1) * limit))
        && data.incidents.every((line) => uuidPattern.test(line.id) && uuidPattern.test(line.requestItemId)
            && typeof line.name === 'string' && typeof line.unit === 'string'
            && ['flagged', 'found', 'loss', 'unresolved'].every((key) => isStoredQuantity(line[key], { unit: line.unit }))
            && line.flagged === line.found + line.loss + line.unresolved
            && validTimestamp(line.createdAt) && typeof line.actor === 'string' && typeof line.notes === 'string'
            && Number.isSafeInteger(line.resolutionCount) && line.resolutionCount >= 0
            && Array.isArray(line.resolutions) && line.resolutions.length === Math.min(20, line.resolutionCount)
            && line.resolutions.every((entry) => uuidPattern.test(entry.id) && ['good', 'damaged', 'loss'].includes(entry.outcome)
                && isStoredQuantity(entry.quantity, { allowZero: false, unit: line.unit })
                && validTimestamp(entry.createdAt) && typeof entry.actor === 'string' && typeof entry.reason === 'string'));
}

async function getBookingMissing(request, response) {
    const { page = '1', limit = '20', at = null } = request.query;

    if (!uuidPattern.test(request.params.id) || Object.keys(request.query).some((key) => !['page', 'limit', 'at'].includes(key))
        || typeof page !== 'string' || !/^\d+$/.test(page) || Number(page) < 1 || Number(page) > 10000
        || typeof limit !== 'string' || !/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 20
        || (at !== null && !validTimestamp(at))) {
        return response.status(400).json({ error: { code: 'LIFECYCLE_INVALID', message: 'Check the missing-equipment history filters.' } });
    }

    // INFO before a bounded, user-scoped read; no student or incident details are logged.
    console.log(`[INFO] missing.read_started page=${page}`);

    try {
        const { data, error } = await request.auth.supabase.rpc('get_booking_missing', {
            p_request_id: request.params.id, p_page: Number(page), p_limit: Number(limit), p_at: at,
        }).abortSignal(AbortSignal.timeout(15000));

        if (error) {
            const status = { LIFECYCLE_FORBIDDEN: 403, LIFECYCLE_NOT_FOUND: 404, LIFECYCLE_INVALID: 400 }[error.message];

            if (status) return response.status(status).json({ error: { code: error.message, message: 'Missing-equipment history is unavailable for this account or filter.' } });

            throw new Error('Missing history unavailable');
        }

        // Postgres normalizes timestamp offsets; compare instants while retaining the exact booking version.
        const normalized = { ...data, at };

        if (!validMissingPage(normalized, { id: request.params.id, page: Number(page), limit: Number(limit), at })
            || (at === null && data.at !== null)
            || (at !== null && Date.parse(data.at) !== Date.parse(at))) throw new Error('Incomplete missing history');

        response.set('Cache-Control', 'no-store');

        // INFO after the complete page has been validated.
        console.log(`[INFO] missing.read_completed count=${data.incidents.length}`);

        return response.json(normalized);
    } catch {
        // ERROR when the complete read cannot be verified; no partial history is returned.
        console.error('[ERROR] missing.read_failed nextAction=retry_read');

        return response.status(503).json({ error: { code: 'MISSING_READ_UNAVAILABLE', message: 'Unable to load missing-equipment history. Retry the read.' } });
    }
}

module.exports = { getBookingMissing, validMissingPage };
