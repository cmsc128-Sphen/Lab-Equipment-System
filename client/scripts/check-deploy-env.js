import { loadEnv } from 'vite'

import { pathToFileURL } from 'node:url'

export function checkDeploymentEnvironment(env) {
    const url = env.VITE_SUPABASE_URL

    const key = env.VITE_SUPABASE_PUBLISHABLE_KEY

    if (!url || !key || /your-project|placeholder/i.test(url) || /your_key|placeholder/i.test(key)) {
        throw new Error('Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY before deploying the frontend.')
    }

    const project = new URL(url)

    if (project.protocol !== 'https:' || project.username || project.password || project.pathname !== '/' || project.search || project.hash) {
        throw new Error('Use the HTTPS Supabase project origin for the hosted frontend.')
    }

    if (!key.startsWith('sb_publishable_')) {
        let role

        try {
            role = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role
        } catch {
            throw new Error('Use a Supabase publishable key or legacy anon key in the frontend.')
        }

        if (role !== 'anon') throw new Error('A server secret or service-role key must never be deployed in the frontend.')
    }
}

// INFO only after required public settings pass validation; values are deliberately omitted.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        checkDeploymentEnvironment(loadEnv('production', process.cwd(), 'VITE_'))

        console.log('[INFO] hosting.frontend_configuration_valid')
    } catch (error) {
        // ERROR for a failed preflight; error messages contain setting names but never supplied values.
        console.error(`[ERROR] hosting.frontend_configuration_invalid message=${error.message}`)

        process.exitCode = 1
    }
}
