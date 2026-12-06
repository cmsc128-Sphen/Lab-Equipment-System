const path = require('node:path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { createGmailTransport, classifySendError } = require('../notifications');

async function main() {
    const recipient = process.argv[2];

    if (!recipient || !/^[^@\s<>]+@[^@\s<>]+$/.test(recipient)) {
        console.error('[ERROR] email_test.invalid_recipient nextAction=provide_one_email_argument');

        process.exitCode = 1;

        return;
    }

    const transport = createGmailTransport();

    try {
        // INFO before this explicitly requested test; no queue or booking data is read.
        console.log('[INFO] email_test.sending count=1');

        const result = await transport.sendMail({
            from: { name: 'Lab Equipment System', address: process.env.EMAIL.trim() },
            to: { address: recipient },
            subject: 'Lab Equipment System — Gmail connection test',
            text: 'This is the requested test email from the Lab Equipment System.\n\nThe server is testing Gmail HTTPS API delivery with OAuth. No booking was created or changed by this test.\n\nLab Equipment System',
        });

        if (!result.accepted?.length || !result.messageId) {
            throw new Error('Gmail API acceptance unconfirmed');
        }

        // INFO after Gmail accepts the test; inbox arrival still requires recipient confirmation.
        console.log('[INFO] email_test.accepted count=1 inboxDelivery=not_confirmed');
    } catch (error) {
        const outcome = classifySendError(error);

        // ERROR for test failure; only a sanitized category is printed, never provider response bodies.
        console.error(`[ERROR] email_test.failed code=${outcome.code} nextAction=check_credentials_network_or_inbox_before_retry`);

        process.exitCode = 1;
    } finally {
        transport.close();
    }
}

main().catch(() => {
    // ERROR for missing/invalid local settings; do not expose their values.
    console.error('[ERROR] email_test.configuration_failed nextAction=check_server_env');

    process.exitCode = 1;
});
