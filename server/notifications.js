const nodemailer = require('nodemailer');

const { createClient } = require('@supabase/supabase-js');

function createGmailTransport(env = process.env) {
    const email = env.EMAIL?.trim();

    const password = env.APP_PASSWORD?.replace(/\s/g, '');

    if (!email || !/^[^@\s<>]+@[^@\s<>]+$/.test(email) || !password) {
        throw new Error('Set EMAIL and APP_PASSWORD in server/.env.');
    }

    return nodemailer.createTransport({
        service: 'gmail',
        auth: { user: email, pass: password },
        connectionTimeout: 15000,
        greetingTimeout: 15000,
        socketTimeout: 45000,
        disableFileAccess: true,
        disableUrlAccess: true,
        logger: false,
        debug: false,
    });
}

function buildBookingEmail(payload) {
    const descriptions = {
        'booking.submitted': ['New booking request', 'A student submitted a booking for staff review.'],
        'booking.approved': ['Booking approved', 'Your booking has been approved. Wait for a ready-for-pickup notification before collecting items.'],
        'booking.denied': ['Booking disapproved', 'Your booking has been disapproved.'],
        'booking.ready': ['Booking ready for pickup', 'Your booking is ready for pickup from the laboratory.'],
    };

    const description = descriptions[payload?.eventType];

    const booking = payload?.request;

    if (payload?.schemaVersion !== 1 || !description || !booking?.reference || !Array.isArray(booking.items)) {
        throw new Error('NOTIFICATION_PAYLOAD_INVALID');
    }

    const details = [
        description[1],
        '',
        `Reference: ${booking.reference}`,
        `Course: ${booking.subject || '—'}`,
        `Purpose: ${booking.purpose || '—'}`,
        `Pickup date: ${booking.pickupDate || '—'}`,
        `Expected return: ${booking.returnDate || '—'}`,
        '',
        'Items:',
    ];

    for (const item of booking.items) {
        const showRequested = ['booking.submitted', 'booking.denied'].includes(payload.eventType);

        const quantity = showRequested ? item.requested : item.approved;

        if (!Number.isSafeInteger(quantity) || quantity < 0 || !Number.isSafeInteger(item.quantityScale) || item.quantityScale <= 0) {
            throw new Error('NOTIFICATION_PAYLOAD_INVALID');
        }

        details.push(`- ${item.name}: ${quantity / item.quantityScale} ${item.unit}`);
    }

    if (booking.staffNotes) {
        details.push('', `Staff notes: ${booking.staffNotes}`);
    }

    if (payload.eventType === 'booking.denied' && booking.denialReason) {
        details.push('', `Reason: ${booking.denialReason}`);
    }

    details.push('', 'Lab Equipment System');

    return {
        subject: `${description[0]} — ${String(booking.reference).replace(/[\r\n]/g, ' ')}`,
        text: details.join('\n'),
    };
}

function classifySendError(error) {
    const responseCode = Number(error.responseCode);

    // Explicit SMTP rejection means the message was not accepted; only temporary rejections retry.
    if (responseCode >= 400 && responseCode < 500) {
        return { status: 'failed', code: 'SMTP_TEMPORARY_REJECTION' };
    }

    if (responseCode >= 500 && responseCode < 600 || error.code === 'EAUTH') {
        return { status: 'cancelled', code: 'SMTP_REJECTED' };
    }

    if (['EDNS', 'ECONNECTION'].includes(error.code)) {
        return { status: 'failed', code: 'SMTP_CONNECTION_FAILED' };
    }

    // Socket/time-out failures can happen after acceptance. Hold them for manual reconciliation.
    return { status: 'uncertain', code: 'SMTP_OUTCOME_UNCERTAIN' };
}

function createNotificationWorker({ supabase, transport, sender, intervalMs = 15000 }) {
    let timer;

    let running;

    let stopped = false;

    async function rpc(name, args) {
        const { data, error } = await supabase.rpc(name, args).abortSignal(AbortSignal.timeout(15000));

        if (error) {
            throw new Error('NOTIFICATION_DATABASE_UNAVAILABLE');
        }

        return data;
    }

    async function processOne() {
        // INFO before claiming; recipient identity and credentials are deliberately omitted.
        console.log('[INFO] notifications.claim_started');

        const delivery = await rpc('claim_notification');

        if (!delivery) {
            // INFO for an idle poll; no delivery was claimed or sent.
            console.log('[INFO] notifications.idle');

            return;
        }

        let message;

        let outcome;

        try {
            message = buildBookingEmail(delivery.payload);
        } catch {
            outcome = { status: 'cancelled', code: 'NOTIFICATION_PAYLOAD_INVALID' };
        }

        if (message) {
            try {
                // INFO before SMTP; attempt counts the persisted delivery attempts.
                console.log(`[INFO] notifications.send_started attempt=${delivery.attemptCount}`);

                const info = await transport.sendMail({
                    from: { name: 'Lab Equipment System', address: sender },
                    to: { address: delivery.recipientEmail },
                    messageId: `<les-${delivery.id}@${sender.split('@')[1]}>`,
                    ...message,
                });

                if (!info.accepted?.length || !info.messageId) {
                    outcome = { status: 'uncertain', code: 'SMTP_ACCEPTANCE_UNCONFIRMED' };
                } else {
                    outcome = { status: 'accepted', messageId: info.messageId };
                }
            } catch (error) {
                outcome = classifySendError(error);
            }
        }

        const saved = await rpc('finish_notification', {
            p_id: delivery.id,
            p_claim_token: delivery.claimToken,
            p_status: outcome.status,
            p_message_id: outcome.messageId ?? null,
            p_error_code: outcome.code ?? null,
        });

        if (!saved) {
            throw new Error('NOTIFICATION_CLAIM_LOST');
        }

        if (outcome.status === 'accepted') {
            // INFO only after SMTP acceptance and durable acknowledgement; not proof of inbox delivery.
            console.log('[INFO] notifications.accepted delivery=not_confirmed');
        } else {
            // WARN for held/retryable/rejected delivery; safe code explains the required recovery.
            console.warn(`[WARN] notifications.send_incomplete status=${outcome.status} code=${outcome.code} nextAction=${outcome.status === 'failed' && delivery.attemptCount < 5 ? 'retry_later' : 'review_delivery'}`);
        }
    }

    function runOnce() {
        if (running || stopped) {
            return running ?? Promise.resolve();
        }

        running = processOne().catch(() => {
            // ERROR for claim/ack failure; expired in-flight claims become uncertain, never blindly resent.
            console.error('[ERROR] notifications.process_failed nextAction=retry_poll_and_review_uncertain');
        }).finally(() => {
            running = null;
        });

        return running;
    }

    return {
        runOnce,
        start() {
            if (timer || stopped) {
                return;
            }

            // INFO on worker startup; interval describes polling, not promised delivery latency.
            console.log(`[INFO] notifications.worker_started intervalMs=${intervalMs}`);

            timer = setInterval(runOnce, intervalMs);

            timer.unref();

            void runOnce();
        },
        async stop() {
            stopped = true;

            clearInterval(timer);

            await running;

            transport.close?.();

            // INFO after the in-flight operation settles and SMTP resources close.
            console.log('[INFO] notifications.worker_stopped');
        },
    };
}

function startNotificationWorker(env = process.env) {
    if (env.EMAIL_WORKER_ENABLED !== 'true') {
        // INFO when sending is deliberately disabled; normal API startup continues.
        console.log('[INFO] notifications.worker_disabled enable=EMAIL_WORKER_ENABLED');

        return null;
    }

    if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
        throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY for the notification worker.');
    }

    const transport = createGmailTransport(env);

    const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    const worker = createNotificationWorker({ supabase, transport, sender: env.EMAIL.trim() });

    worker.start();

    return worker;
}

module.exports = { createGmailTransport, buildBookingEmail, classifySendError, createNotificationWorker, startNotificationWorker };
