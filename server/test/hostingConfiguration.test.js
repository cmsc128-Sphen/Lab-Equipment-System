const test = require('node:test');

const assert = require('node:assert/strict');

const { deploymentVariables, configureRailway } = require('../scripts/configure-railway');

const env = Object.fromEntries(['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY', 'EMAIL',
    'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'].map((name) => [name, `private-${name}`]));

const id = '11111111-1111-4111-8111-111111111111';

test('Railway bootstrap sends secrets only through stdin, uses explicit targets and keeps mail/deploy disabled', () => {
    const calls = [];

    configureRailway({ cli: 'railway', projectId: id, environmentId: id, serviceId: id, frontendOrigin: 'https://les.example.com', env,
        spawnImpl: (cli, args, options) => {
            calls.push({ cli, args, options });

            assert.equal(args.includes('--skip-deploys'), true);

            assert.equal(args.includes('--stdin'), true);

            assert.equal(JSON.stringify(args).includes('private-'), false);

            return { status: 0 };
        },
    });

    assert.equal(calls.find((call) => call.args[2] === 'GOOGLE_CLIENT_SECRET').options.input, env.GOOGLE_CLIENT_SECRET);

    assert.equal(calls.find((call) => call.args[2] === 'EMAIL_WORKER_ENABLED').options.input, 'false');

    assert.equal(calls.some((call) => call.args.includes('APP_PASSWORD')), false);
});

test('missing variables or an invalid target fail before any remote configuration is touched', () => {
    let calls = 0;

    const configure = (options) => configureRailway({ cli: 'railway', projectId: id, environmentId: id, serviceId: id,
        frontendOrigin: 'https://les.example.com', env, spawnImpl: () => { calls += 1; return { status: 0 }; }, ...options });

    assert.throws(() => configure({ env: { ...env, GOOGLE_REFRESH_TOKEN: '' } }), /GOOGLE_REFRESH_TOKEN/);

    assert.throws(() => configure({ serviceId: '' }), /exact Railway/);

    assert.throws(() => deploymentVariables(env, 'http://localhost:5173'), /HTTPS/);

    assert.equal(calls, 0);
});
