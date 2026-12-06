const test = require('node:test');

const assert = require('node:assert/strict');

const { spawnSync } = require('node:child_process');

const { createShutdown } = require('../shutdown');

test('shutdown awaits both HTTP and mail completion and repeat signals share one cleanup', async () => {
    const calls = [];

    let finishHttp;

    let finishMail;

    const mail = new Promise((resolve) => { finishMail = resolve; });

    const shutdown = createShutdown({ server: {
        close(callback) { calls.push('http.close'); finishHttp = callback; },
        closeAllConnections() { calls.push('http.force'); },
    }, worker: { stop() { calls.push('mail.stop'); return mail; } } });

    const first = shutdown();

    assert.equal(shutdown(), first);

    finishHttp();

    let complete = false;

    first.then(() => { complete = true; });

    await Promise.resolve();

    assert.equal(complete, false);

    finishMail();

    await first;

    assert.equal(complete, true);

    assert.deepEqual(calls, ['http.close', 'mail.stop']);
});

test('an HTTP drain timeout closes HTTP connections while keeping the mail acknowledgement awaited', async () => {
    let finishHttp;

    let finishMail;

    let forceHttp;

    const forced = new Promise((resolve) => { forceHttp = resolve; });

    const mail = new Promise((resolve) => { finishMail = resolve; });

    const shutdown = createShutdown({ drainMs: 5, server: {
        close(callback) { finishHttp = callback; },
        closeAllConnections() { forceHttp(); finishHttp(); },
    }, worker: { stop: () => mail } });

    let complete = false;

    const stopping = shutdown().then(() => { complete = true; });

    await forced;

    assert.equal(complete, false);

    finishMail();

    await stopping;

    assert.equal(complete, true);
});

test('one-shot dispatch stays disabled without opt-in and fails safely for incomplete configuration', () => {
    // Child processes override all relevant flags; these checks cannot send or claim real mail.
    const disabled = spawnSync(process.execPath, ['scripts/dispatch-notifications.js'], {
        cwd: require('node:path').join(__dirname, '..'),
        env: { ...process.env, EMAIL_WORKER_ENABLED: 'false' }, encoding: 'utf8',
    });

    assert.equal(disabled.status, 0);

    assert.match(disabled.stdout, /worker_disabled/);

    const invalid = spawnSync(process.execPath, ['scripts/dispatch-notifications.js'], {
        cwd: require('node:path').join(__dirname, '..'),
        env: { ...process.env, EMAIL_WORKER_ENABLED: 'true', SUPABASE_SECRET_KEY: '', EMAIL: 'private@example.invalid', GOOGLE_REFRESH_TOKEN: 'do-not-log-this' },
        encoding: 'utf8',
    });

    assert.equal(invalid.status, 1);

    assert.match(invalid.stderr, /dispatch_failed/);

    assert.doesNotMatch(invalid.stdout + invalid.stderr, /private@example|do-not-log-this/);
});
