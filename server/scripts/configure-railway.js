const fs = require('node:fs');

const path = require('node:path');

const { spawnSync } = require('node:child_process');

const dotenv = require('dotenv');

function deploymentVariables(env, frontendOrigin) {
    const frontend = new URL(frontendOrigin);

    if (frontend.protocol !== 'https:' || frontend.pathname !== '/' || frontend.username || frontend.password || frontend.search || frontend.hash) {
        throw new Error('Use the deployed HTTPS frontend origin.');
    }

    const names = ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY', 'EMAIL',
        'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'];

    const variables = {};

    for (const name of names) {
        if (!env[name]?.trim()) throw new Error(`Missing local setting: ${name}`);

        variables[name] = env[name].trim();
    }

    return { ...variables, NODE_ENV: 'production', HOST: '0.0.0.0', PORT: '8000',
        EMAIL_WORKER_ENABLED: 'false', EMAIL_APP_URL: frontend.origin,
        CLIENT_ORIGINS: frontend.origin,
        PICKUP_INSTRUCTIONS: env.PICKUP_INSTRUCTIONS || 'Collect your prepared items from laboratory staff. Have your request reference ready.',
    };
}

function configureRailway({ cli, projectId, environmentId, serviceId, frontendOrigin, env, spawnImpl = spawnSync }) {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (!cli || [projectId, environmentId, serviceId].some((value) => !uuid.test(value ?? ''))) {
        throw new Error('Provide the exact Railway project, environment and service IDs.');
    }

    const variables = deploymentVariables(env, frontendOrigin);

    // INFO before uploading the whitelisted server settings; values stay out of args/stdout/stderr.
    console.log(`[INFO] hosting.railway_configuration_started count=${Object.keys(variables).length} sending=false`);

    for (const [name, value] of Object.entries(variables)) {
        const result = spawnImpl(cli, ['variable', 'set', name, '--stdin', '--skip-deploys',
            '--project', projectId, '--environment', environmentId, '--service', serviceId], {
            input: value, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        });

        if (result.error || result.status !== 0) throw new Error(`Railway setting upload failed: ${name}`);
    }

    // INFO only after every setting upload succeeds; deploy remains a separate explicit operation.
    console.log('[INFO] hosting.railway_configuration_completed sending=false deploy=false');
}

if (require.main === module) {
    try {
        const [cli, projectId, environmentId, serviceId, frontendOrigin] = process.argv.slice(2);

        const env = dotenv.parse(fs.readFileSync(path.join(__dirname, '..', '.env')));

        configureRailway({ cli, projectId, environmentId, serviceId, frontendOrigin, env });
    } catch (error) {
        // ERROR contains only controlled setting names or validation messages, never CLI/provider output.
        console.error(`[ERROR] hosting.railway_configuration_failed message=${error.message}`);

        process.exitCode = 1;
    }
}

module.exports = { deploymentVariables, configureRailway };
