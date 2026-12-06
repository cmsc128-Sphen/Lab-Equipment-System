const path = require('node:path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { startNotificationWorker } = require('../notifications');

async function main() {
    const worker = startNotificationWorker(process.env, { start: false });

    if (!worker) return;

    try {
        // INFO for a one-shot job; no HTTP endpoint or public trigger is exposed.
        console.log('[INFO] notifications.dispatch_started mode=one_shot');

        const result = await worker.runBatch();

        if (result.failed) process.exitCode = 1;
    } finally {
        await worker.stop();
    }
}

main().catch(() => {
    // ERROR without environment or SMTP details; scheduler retry can claim only eligible durable work.
    console.error('[ERROR] notifications.dispatch_failed nextAction=check_server_configuration');

    process.exitCode = 1;
});
