const path = require('node:path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { createGmailTransport } = require('../notifications');

async function main() {
    const transport = createGmailTransport();

    try {
        // INFO before refreshing/verifying sender credentials; no email is submitted.
        console.log('[INFO] notifications.verify_started send=false');

        await transport.verify();

        // INFO after the authorized account matches EMAIL; this does not prove delivery.
        console.log('[INFO] notifications.verify_completed send=false');
    } finally {
        transport.close();
    }
}

main().catch(() => {
    // ERROR with no provider body or credentials; sending stays disabled until setup is corrected.
    console.error('[ERROR] notifications.verify_failed nextAction=authorize_correct_sender');

    process.exitCode = 1;
});
