const nodemailer = require('nodemailer');

const { OAuth2Client } = require('google-auth-library');

function deliveryError(status, code) {
    return Object.assign(new Error(code), { deliveryOutcome: { status, code } });
}

function gmailSettings(env) {
    const email = env.EMAIL?.trim();

    if (!email || !/^[^@\s<>]+@[^@\s<>]+$/.test(email)
        || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REFRESH_TOKEN) {
        throw new Error('Set EMAIL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN in the server environment.');
    }

    return { email, clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, refreshToken: env.GOOGLE_REFRESH_TOKEN };
}

function createGmailTransport(env = process.env, { authClient, fetchImpl = fetch } = {}) {
    const settings = gmailSettings(env);

    const auth = authClient ?? new OAuth2Client({ clientId: settings.clientId, clientSecret: settings.clientSecret,
        transporterOptions: { timeout: 15000 } });

    auth.setCredentials({ refresh_token: settings.refreshToken });

    // Nodemailer composes MIME in memory only. No SMTP connection or socket is created.
    const composer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows',
        disableFileAccess: true, disableUrlAccess: true });

    let verifiedToken;

    let closed = false;

    async function accessToken() {
        let token;

        try {
            token = (await auth.getAccessToken()).token;

            if (!token) throw new Error('Token missing');
        } catch {
            // WARN before any send attempt; refresh failures are safe to retry through the durable outbox.
            console.warn('[WARN] notifications.oauth_unavailable nextAction=check_sender_authorization');

            throw deliveryError('failed', 'GMAIL_AUTH_UNAVAILABLE');
        }

        if (verifiedToken === token) return token;

        let response;

        try {
            response = await fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', {
                headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000), redirect: 'error',
            });
        } catch {
            throw deliveryError('failed', 'GMAIL_SENDER_CHECK_UNAVAILABLE');
        }

        const identity = await response.json().catch(() => null);

        if (!response.ok) {
            if (response.status === 401) auth.setCredentials({ refresh_token: settings.refreshToken });

            throw deliveryError('failed', 'GMAIL_SENDER_CHECK_UNAVAILABLE');
        }

        if (identity?.email_verified !== true || identity?.email?.toLowerCase() !== settings.email.toLowerCase()) {
            throw deliveryError('cancelled', 'GMAIL_SENDER_MISMATCH');
        }

        verifiedToken = token;

        // INFO after verifying the authorized mailbox; no mailbox or token is logged.
        console.log('[INFO] notifications.sender_verified provider=gmail_api');

        return token;
    }

    return {
        async verify() {
            if (closed) throw deliveryError('failed', 'GMAIL_TRANSPORT_CLOSED');

            await accessToken();

            return true;
        },
        async sendMail(message) {
            if (closed) throw deliveryError('failed', 'GMAIL_TRANSPORT_CLOSED');

            const recipient = message.to?.address;

            if (message.from?.address?.toLowerCase() !== settings.email.toLowerCase()
                || typeof recipient !== 'string' || !/^[^@\s<>]+@[^@\s<>]+$/.test(recipient)
                || typeof message.subject !== 'string' || typeof message.text !== 'string') {
                throw deliveryError('cancelled', 'GMAIL_MESSAGE_INVALID');
            }

            let mime;

            try {
                mime = await composer.sendMail({ from: message.from, to: message.to,
                    subject: message.subject, text: message.text, messageId: message.messageId });
            } catch {
                throw deliveryError('cancelled', 'GMAIL_MESSAGE_INVALID');
            }

            const token = await accessToken();

            let response;

            try {
                // INFO immediately before the sole send attempt; retry policy remains database-owned.
                console.log('[INFO] notifications.gmail_send_started transport=https');

                response = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ raw: mime.message.toString('base64url') }),
                    signal: AbortSignal.timeout(45000), redirect: 'error',
                });
            } catch {
                throw deliveryError('uncertain', 'GMAIL_API_OUTCOME_UNCERTAIN');
            }

            const result = await response.json().catch(() => null);

            if (response.ok && typeof result?.id === 'string' && result.id) {
                return { accepted: [recipient], messageId: result.id };
            }

            if (response.status === 401) {
                auth.setCredentials({ refresh_token: settings.refreshToken });

                verifiedToken = null;

                throw deliveryError('failed', 'GMAIL_API_AUTH_REJECTED');
            }

            const retryableQuota = result?.error?.errors?.some((error) => ['rateLimitExceeded', 'userRateLimitExceeded', 'dailyLimitExceeded'].includes(error.reason));

            if (response.status === 429 || (response.status === 403 && retryableQuota)) {
                throw deliveryError('failed', 'GMAIL_API_RATE_LIMITED');
            }

            if (response.status >= 400 && response.status < 500) {
                throw deliveryError('cancelled', 'GMAIL_API_REJECTED');
            }

            // A timeout, 5xx, or malformed success can follow acceptance. Never blindly resend it.
            throw deliveryError('uncertain', 'GMAIL_API_OUTCOME_UNCERTAIN');
        },
        close() {
            closed = true;

            composer.close();
        },
    };
}

function classifySendError(error) {
    const outcome = error?.deliveryOutcome;

    if (['failed', 'cancelled', 'uncertain'].includes(outcome?.status) && /^GMAIL_[A-Z_]+$/.test(outcome.code ?? '')) {
        return { status: outcome.status, code: outcome.code };
    }

    return { status: 'uncertain', code: 'GMAIL_API_OUTCOME_UNCERTAIN' };
}


module.exports = { createGmailTransport, gmailSettings, classifySendError };
