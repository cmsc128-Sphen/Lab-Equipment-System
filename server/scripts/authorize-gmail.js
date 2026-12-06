const path = require('node:path');

const fs = require('node:fs/promises');

const envPath = path.join(__dirname, '..', '.env');

require('dotenv').config({ path: envPath, quiet: true });

const { authorizeSender, withRefreshToken } = require('../notifications/authorize');

authorizeSender({
    persistToken: async (token) => {
        const contents = await fs.readFile(envPath, 'utf8').catch((error) => {
            if (error.code === 'ENOENT') return '';

            throw error;
        });

        await fs.writeFile(envPath, withRefreshToken(contents, token), { mode: 0o600 });
    },
    onReady: (url) => {
        // INFO with a consent URL containing state/client ID only, never an access token or client secret.
        console.log(`[INFO] notifications.oauth_consent Open this URL in your browser:\n${url}`);
    },
}).catch(() => {
    // ERROR without Google responses, callback codes or credentials; the sender can safely restart consent.
    console.error('[ERROR] notifications.oauth_failed nextAction=check_google_client_redirect_and_sender');

    process.exitCode = 1;
});
