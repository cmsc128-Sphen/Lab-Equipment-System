const http = require('node:http');

const { randomBytes, timingSafeEqual } = require('node:crypto');

const { OAuth2Client } = require('google-auth-library');

const scopes = ['https://www.googleapis.com/auth/gmail.send', 'openid', 'email'];

function matchingState(received, expected) {
    const supplied = Buffer.from(received ?? '');

    const wanted = Buffer.from(expected);

    return supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
}

function withRefreshToken(contents, token) {
    if (typeof token !== 'string' || !token || /[\r\n]/.test(token)) throw new Error('Invalid refresh token');

    const line = `GOOGLE_REFRESH_TOKEN=${JSON.stringify(token)}`;

    return /^GOOGLE_REFRESH_TOKEN=.*$/m.test(contents)
        ? contents.replace(/^GOOGLE_REFRESH_TOKEN=.*$/gm, () => line)
        : contents + (contents.endsWith('\n') ? '' : '\n') + line + '\n';
}

async function authorizeSender({ env = process.env, authClient, fetchImpl = fetch, persistToken, onReady, timeoutMs = 900000 }) {
    const redirect = new URL(env.GOOGLE_REDIRECT_URI || 'http://127.0.0.1:8085/oauth/callback');

    if (!env.EMAIL || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !persistToken
        || redirect.protocol !== 'http:' || redirect.hostname !== '127.0.0.1' || !redirect.port
        || redirect.pathname !== '/oauth/callback' || redirect.search || redirect.hash || redirect.username || redirect.password) {
        throw new Error('Configure the sender, OAuth client and loopback callback before authorization.');
    }

    const auth = authClient ?? new OAuth2Client({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET,
        redirectUri: redirect.href, transporterOptions: { timeout: 15000 } });

    const state = randomBytes(32).toString('base64url');

    const proof = await auth.generateCodeVerifierAsync();

    const authorizationUrl = auth.generateAuthUrl({ scope: scopes, access_type: 'offline', prompt: 'consent',
        state, code_challenge: proof.codeChallenge, code_challenge_method: 'S256' });

    return new Promise((resolve, reject) => {
        let redeeming = false;

        let timer;

        function finish(error) {
            clearTimeout(timer);

            server.close();

            server.closeIdleConnections();

            if (error) reject(new Error('GMAIL_AUTHORIZATION_FAILED'));
            else resolve();
        }

        const server = http.createServer(async (request, response) => {
            response.setHeader('Cache-Control', 'no-store');

            response.setHeader('Referrer-Policy', 'no-referrer');

            const url = new URL(request.url, redirect.origin);

            if (request.method !== 'GET' || url.pathname !== redirect.pathname) {
                response.writeHead(404).end('Not found.');

                return;
            }

            if (!matchingState(url.searchParams.get('state'), state)) {
                response.writeHead(400).end('Invalid authorization state. Return to the authorization link.');

                return;
            }

            if (redeeming) {
                response.writeHead(409).end('Authorization is already being processed.');

                return;
            }

            redeeming = true;

            clearTimeout(timer);

            try {
                const code = url.searchParams.get('code');

                if (url.searchParams.has('error') || !code || code.length > 4096) throw new Error('Authorization denied');

                const { tokens } = await auth.getToken({ code, codeVerifier: proof.codeVerifier, redirect_uri: redirect.href });

                const granted = new Set((tokens.scope ?? '').split(' '));

                if (!tokens.refresh_token || !tokens.access_token || !granted.has(scopes[0])) throw new Error('Required consent missing');

                const identityResponse = await fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', {
                    headers: { Authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(15000), redirect: 'error',
                });

                const identity = await identityResponse.json();

                if (!identityResponse.ok || identity.email_verified !== true
                    || identity.email?.toLowerCase() !== env.EMAIL.trim().toLowerCase()) throw new Error('Wrong sender account');

                await persistToken(tokens.refresh_token);

                // INFO after consent, mailbox verification and local persistence; tokens/mailbox are omitted.
                console.log('[INFO] notifications.oauth_saved nextAction=verify_then_enable_worker');

                response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Sender authorized. The refresh token was saved locally. You can close this tab.');

                finish();
            } catch {
                response.writeHead(400).end('Sender authorization failed. Check the server configuration and restart authorization.');

                finish(new Error('Authorization failed'));
            }
        });

        server.once('error', finish);

        server.listen(Number(redirect.port), '127.0.0.1', () => {
            // INFO before waiting for consent; the callback is local-only and no mail will be sent.
            console.log('[INFO] notifications.oauth_started callback=loopback send=false');

            timer = setTimeout(() => {
                // WARN when the local consent window expires; restarting creates a fresh state and PKCE pair.
                console.warn('[WARN] notifications.oauth_timed_out nextAction=restart_authorization');

                finish(new Error('Authorization timed out'));
            }, timeoutMs);

            try {
                onReady(authorizationUrl);
            } catch {
                finish(new Error('Authorization could not start'));
            }
        });
    });
}

module.exports = { authorizeSender, withRefreshToken, scopes };
