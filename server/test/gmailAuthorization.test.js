const test = require('node:test');

const assert = require('node:assert/strict');

const http = require('node:http');

const { authorizeSender, withRefreshToken, scopes } = require('../notifications/authorize');

async function callbackOrigin() {
    const server = http.createServer();

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    const origin = `http://127.0.0.1:${server.address().port}`;

    await new Promise((resolve) => server.close(resolve));

    return origin;
}

test('sender authorization requires matching state, PKCE, send consent and the configured verified mailbox before saving', async () => {
    const origin = await callbackOrigin();

    const saved = [];

    const exchanged = [];

    let authorization;

    let ready;

    const waiting = new Promise((resolve) => { ready = resolve; });

    const operation = authorizeSender({
        env: { EMAIL: 'sender@example.invalid', GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REDIRECT_URI: origin + '/oauth/callback' },
        timeoutMs: 3000,
        authClient: {
            async generateCodeVerifierAsync() { return { codeVerifier: 'verifier', codeChallenge: 'challenge' }; },
            generateAuthUrl(options) { authorization = options; return 'https://accounts.google.com/consent'; },
            async getToken(options) {
                exchanged.push(options);

                return { tokens: { access_token: 'access-secret', refresh_token: 'refresh-secret', scope: scopes.join(' ') } };
            },
        },
        fetchImpl: async () => Response.json({ email: 'sender@example.invalid', email_verified: true }),
        persistToken: async (token) => { saved.push(token); },
        onReady: ready,
    });

    await waiting;

    // A cross-site or stale callback must not consume the valid authorization flow.
    assert.equal((await fetch(origin + '/oauth/callback?state=wrong&code=bad')).status, 400);

    assert.equal(exchanged.length, 0);

    const response = await fetch(origin + `/oauth/callback?state=${authorization.state}&code=accepted-code`);

    await operation;

    assert.equal(response.status, 200);

    assert.doesNotMatch(await response.text(), /refresh-secret|access-secret/);

    assert.equal(authorization.access_type, 'offline');

    assert.equal(authorization.code_challenge_method, 'S256');

    assert.equal(exchanged[0].codeVerifier, 'verifier');

    assert.deepEqual(saved, ['refresh-secret']);
});

test('a denied grant, missing scope or wrong mailbox never persists a sender refresh token', async () => {
    for (const mode of ['denied', 'scope', 'mailbox']) {
        const origin = await callbackOrigin();

        let state;

        let ready;

        let writes = 0;

        const waiting = new Promise((resolve) => { ready = resolve; });

        const operation = authorizeSender({
            env: { EMAIL: 'sender@example.invalid', GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REDIRECT_URI: origin + '/oauth/callback' },
            timeoutMs: 3000,
            authClient: {
                async generateCodeVerifierAsync() { return { codeVerifier: 'verifier', codeChallenge: 'challenge' }; },
                generateAuthUrl(options) { state = options.state; return 'https://accounts.google.com/consent'; },
                async getToken() { return { tokens: { access_token: 'access', refresh_token: 'refresh', scope: mode === 'scope' ? 'openid email' : scopes.join(' ') } }; },
            },
            fetchImpl: async () => Response.json({ email: 'wrong@example.invalid', email_verified: true }),
            persistToken: async () => { writes += 1; },
            onReady: ready,
        });

        const rejected = assert.rejects(operation, /GMAIL_AUTHORIZATION_FAILED/);

        await waiting;

        await fetch(origin + `/oauth/callback?state=${state}&${mode === 'denied' ? 'error=access_denied' : 'code=test-code'}`);

        await rejected;

        assert.equal(writes, 0);
    }
});

test('refresh-token persistence preserves other environment settings and literal dollar characters', () => {
    const contents = 'EMAIL=sender@example.invalid\nGOOGLE_REFRESH_TOKEN="old"\nEMAIL_WORKER_ENABLED=false\n';

    const updated = withRefreshToken(contents, 'token-$&-$1');

    assert.match(updated, /GOOGLE_REFRESH_TOKEN="token-\$&-\$1"/);

    assert.match(updated, /EMAIL_WORKER_ENABLED=false/);

    assert.equal(updated.includes('"old"'), false);

    assert.throws(() => withRefreshToken(contents, 'token\nINJECTED=yes'), /Invalid/);
});
