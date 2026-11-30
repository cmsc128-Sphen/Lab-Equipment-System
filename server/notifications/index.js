const { createClient } = require('@supabase/supabase-js');

const { createGmailTransport, classifySendError } = require('./transport');

const { buildBookingEmail } = require('./templates');

const { createNotificationWorker } = require('./worker');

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
