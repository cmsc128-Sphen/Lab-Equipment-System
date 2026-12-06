const { getPickupInstructions } = require('../pickup');

const { createClient } = require('@supabase/supabase-js');

const { createGmailTransport, classifySendError } = require('./transport');

const { buildBookingEmail } = require('./templates');

const { createNotificationWorker } = require('./worker');

const { emailAppUrl } = require('./config');

function startNotificationWorker(env = process.env, { start = true } = {}) {
    if (env.EMAIL_WORKER_ENABLED !== 'true') {
        // INFO when sending is deliberately disabled; normal API startup continues.
        console.log('[INFO] notifications.worker_disabled enable=EMAIL_WORKER_ENABLED');

        return null;
    }

    if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
        throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY for the notification worker.');
    }

    // Validate the link origin before creating transport resources or claiming queued mail.
    const appUrl = emailAppUrl(env);

    const pickupInstructions = getPickupInstructions(env);

    const transport = createGmailTransport(env);

    const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    const worker = createNotificationWorker({ supabase, transport, sender: env.EMAIL.trim(), appUrl, pickupInstructions });

    if (start) worker.start();

    return worker;
}


module.exports = { emailAppUrl, createGmailTransport, buildBookingEmail, classifySendError, createNotificationWorker, startNotificationWorker };
