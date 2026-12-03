const { randomUUID } = require('node:crypto');

const { uuidPattern } = require('../contracts/validation');

function traceBookingSubmission(request, response, next) {
    if (request.method !== 'POST' || request.path !== '/api/bookings') {
        return next();
    }

    const suppliedId = request.get('X-Request-ID');

    const requestId = typeof suppliedId === 'string' && uuidPattern.test(suppliedId)
        ? suppliedId
        : randomUUID();

    const started = performance.now();

    request.submissionTraceId = requestId;

    response.set('X-Request-ID', requestId);

    // INFO on arrival, before parsing/auth; the random trace ID contains no booking identity.
    console.log(`[INFO] bookings.http_started requestId=${requestId} pid=${process.pid} at=${new Date().toISOString()}`);

    response.once('finish', () => {
        // INFO means HTTP finished, not that a booking committed; correlate with submit_completed.
        console.log(`[INFO] bookings.http_finished requestId=${requestId} pid=${process.pid} status=${response.statusCode} elapsedMs=${Math.round(performance.now() - started)}`);
    });

    response.once('close', () => {
        if (!response.writableFinished) {
            // WARN when the socket closes before the response; the mutation outcome remains unknown.
            console.warn(`[WARN] bookings.http_interrupted requestId=${requestId} pid=${process.pid} elapsedMs=${Math.round(performance.now() - started)} nextAction=check_same_submission`);
        }
    });

    next();
}

module.exports = { traceBookingSubmission };
