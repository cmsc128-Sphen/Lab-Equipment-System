const { getPickupInstructions } = require('../pickup');

const { buildBookingEmail } = require('./templates');

const { classifySendError } = require('./transport');

function createNotificationWorker({ supabase, transport, sender, appUrl = 'http://localhost:5173', pickupInstructions = getPickupInstructions(), intervalMs = 15000 }) {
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
            message = buildBookingEmail(delivery.payload, appUrl, pickupInstructions);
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


module.exports = { createNotificationWorker };
