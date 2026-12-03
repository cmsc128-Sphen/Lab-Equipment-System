function sendSubmissionLimit(response, error) {
    if (error?.message !== 'SUBMISSION_RATE_LIMITED') return false;

    let details;

    try {
        details = JSON.parse(error.details);
    } catch {
        return false;
    }

    if (!['booking', 'return'].includes(details?.kind)
        || !Number.isInteger(details.retryAfterSeconds) || details.retryAfterSeconds < 1 || details.retryAfterSeconds > 86400
        || typeof details.resetAt !== 'string' || !Number.isFinite(Date.parse(details.resetAt))) {
        return false;
    }

    // WARN on an authoritative quota rejection; no payload or identity is logged.
    console.warn(`[WARN] submissions.rate_limited kind=${details.kind} retryAfterSeconds=${details.retryAfterSeconds} nextAction=wait_then_retry`);

    response.set('Retry-After', String(details.retryAfterSeconds));

    response.status(429).json({
        error: {
            code: 'SUBMISSION_RATE_LIMITED',
            message: `You have reached the ${details.kind === 'booking' ? 'booking' : 'return report'} limit. Try again in ${Math.ceil(details.retryAfterSeconds / 60)} minute(s). Your entries are kept.`,
            kind: details.kind,
            retryAfterSeconds: details.retryAfterSeconds,
            resetAt: details.resetAt,
        },
    });

    return true;
}

module.exports = { sendSubmissionLimit };
