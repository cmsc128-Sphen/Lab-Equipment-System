const test = require('node:test');

const assert = require('node:assert/strict');

const { createGmailTransport, classifySendError } = require('../notifications/transport');

const env = { EMAIL: 'sender@example.invalid', GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret', GOOGLE_REFRESH_TOKEN: 'refresh-secret' };

const message = { from: { name: 'Lab Equipment System', address: env.EMAIL }, to: { address: 'recipient@example.invalid' },
    subject: 'Booking ready', text: 'Collect 2 beakers.', messageId: '<les-test@example.invalid>' };

function fixture({ status = 200, body = { id: 'gmail-message-id' }, sendError, tokenError, email = env.EMAIL } = {}) {
    const calls = [];

    const credentials = [];

    const auth = { setCredentials(value) { credentials.push(value); }, async getAccessToken() {
        if (tokenError) throw new Error('Sensitive OAuth provider body');

        return { token: 'access-secret' };
    } };

    const transport = createGmailTransport(env, { authClient: auth, fetchImpl: async (url, options) => {
        calls.push({ url, options });

        if (url.includes('/userinfo')) return Response.json({ email, email_verified: true });

        if (sendError) throw sendError;

        return Response.json(body, { status });
    } });

    return { transport, calls, credentials };
}

test('Gmail API sends one MIME message over HTTPS and returns the provider acknowledgement', async () => {
    const { transport, calls } = fixture();

    const result = await transport.sendMail(message);

    assert.deepEqual(result, { accepted: ['recipient@example.invalid'], messageId: 'gmail-message-id' });

    assert.deepEqual(calls.map((call) => call.url), ['https://openidconnect.googleapis.com/v1/userinfo',
        'https://gmail.googleapis.com/gmail/v1/users/me/messages/send']);

    const send = calls[1].options;

    assert.equal(send.method, 'POST');

    assert.equal(send.redirect, 'error');

    assert.equal(send.headers.Authorization, 'Bearer access-secret');

    const raw = JSON.parse(send.body).raw;

    assert.match(raw, /^[A-Za-z0-9_-]+$/);

    const mime = Buffer.from(raw, 'base64url').toString();

    assert.match(mime, /To: recipient@example.invalid/);

    assert.match(mime, /Message-ID: <les-test@example.invalid>/);

    assert.match(mime, /Collect 2 beakers\./);

    assert.doesNotMatch(mime, /client-secret|refresh-secret|access-secret/);

    transport.close();
});

test('sender verification and OAuth failures happen before any send and never silently use another mailbox', async () => {
    const wrong = fixture({ email: 'another@example.invalid' });

    await assert.rejects(wrong.transport.sendMail(message), (error) => classifySendError(error).code === 'GMAIL_SENDER_MISMATCH');

    assert.equal(wrong.calls.length, 1);

    const unavailable = fixture({ tokenError: true });

    await assert.rejects(unavailable.transport.sendMail(message), (error) => classifySendError(error).status === 'failed');

    assert.equal(unavailable.calls.length, 0);

    assert.throws(() => createGmailTransport({ EMAIL: env.EMAIL, APP_PASSWORD: 'obsolete-password' }), /GOOGLE_CLIENT_ID/);

    wrong.transport.close();

    unavailable.transport.close();
});

test('quota rejections retry, permanent rejection cancels, and ambiguous sends are held without an automatic second POST', async () => {
    for (const [options, expected] of [
        [{ status: 429, body: {} }, 'failed'],
        [{ status: 403, body: { error: { errors: [{ reason: 'userRateLimitExceeded' }] } } }, 'failed'],
        [{ status: 403, body: {} }, 'cancelled'],
        [{ status: 400, body: {} }, 'cancelled'],
        [{ status: 500, body: {} }, 'uncertain'],
        [{ status: 200, body: {} }, 'uncertain'],
        [{ sendError: new Error('Response lost') }, 'uncertain'],
    ]) {
        const { transport, calls } = fixture(options);

        await assert.rejects(transport.sendMail(message), (error) => classifySendError(error).status === expected);

        assert.equal(calls.filter((call) => call.options.method === 'POST').length, 1);

        transport.close();
    }
});

test('explicit unauthorized responses invalidate the cached token, while verify sends no email', async () => {
    const { transport, calls, credentials } = fixture({ status: 401, body: {} });

    await transport.verify();

    assert.equal(calls.length, 1);

    assert.equal(calls[0].options.method, undefined);

    await assert.rejects(transport.sendMail(message), (error) => classifySendError(error).code === 'GMAIL_API_AUTH_REJECTED');

    assert.equal(credentials.length, 2);

    await transport.verify();

    assert.equal(calls.filter((call) => call.url.includes('/userinfo')).length, 2);

    transport.close();

    await assert.rejects(transport.sendMail(message), /GMAIL_TRANSPORT_CLOSED/);
});
