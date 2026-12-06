import { createRequire } from 'node:module'

import { fileURLToPath, pathToFileURL } from 'node:url'

const clientRequire = createRequire(new URL('../../client/package.json', import.meta.url))

const { createServer } = await import(pathToFileURL(clientRequire.resolve('vite')))

const { default: react } = await import(pathToFileURL(clientRequire.resolve('@vitejs/plugin-react')))

const html = `<html><body><div id="root"></div><script type="module">
    import React from 'react';
    import ReactDOM from 'react-dom/client';
    import { BrowserRouter } from 'react-router';
    import { AppRoutes } from '/src/App.jsx';
    import { AuthContext } from '/src/auth/AuthContext.js';
    import '/src/index.css';

    function Preview() {
        const [identity, setIdentity] = React.useState(localStorage.getItem('les-test-identity'));
        const [registrationComplete, setRegistrationComplete] = React.useState(false);
        const awaitingIdentity = identity === 'pending-student' && !registrationComplete;
        const profile = identity && !awaitingIdentity ? {
            id: identity, role: identity === 'staff' ? 'admin' : identity === 'lab-aid' ? 'lab_aid' : 'student',
            id_number: '2026-00001', first_name: 'Test', last_name: 'User', is_on_duty: false,
        } : null;
        const session = identity ? {access_token: identity, user: {id: identity}} : null;
        window.__testSession = session;
        window.__setTestIdentity = (value) => {
            if (value) localStorage.setItem('les-test-identity', value);
            else localStorage.removeItem('les-test-identity');
            setRegistrationComplete(false);
            setIdentity(value);
        };
        const account = {
            profile, session, loading: false, error: awaitingIdentity ? 'Your account has no active laboratory profile.' : '',
            retryProfile() { if (window.__testRegistrationComplete) setRegistrationComplete(true); },
            async signIn(email) { window.__setTestIdentity(email.startsWith('pending') ? 'pending-student' : email.startsWith('staff') ? 'staff' : 'student'); },
            async signOut() {
                if (window.__testSignOutFailure) throw new Error('Unable to sign out. Try again.');
                window.__setTestIdentity(null);
            },
            async setDuty(value) { return {isOnDuty: value}; },
        };
        return React.createElement(AuthContext.Provider, {value: account},
            React.createElement(BrowserRouter, null, React.createElement(AppRoutes)));
    }
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode, null, React.createElement(Preview)));
</script></body></html>`

// Use a separate server with no API proxy or environment-file loading. Tests supply every API response.
const server = await createServer({
    configFile: false,
    envDir: false,
    root: fileURLToPath(new URL('../../client/', import.meta.url)),
    plugins: [react()],
    server: { host: '127.0.0.1', port: 5198, strictPort: true },
})

server.middlewares.use(async (request, response, next) => {
    if (request.url.startsWith('/src/') || request.url.startsWith('/node_modules/')
        || request.url.startsWith('/@') || request.url.startsWith('/images/')) {
        return next()
    }

    if (request.url.startsWith('/api/')) {
        response.statusCode = 503

        response.end('Unmocked test API request')

        return
    }

    response.setHeader('Content-Type', 'text/html')

    response.end(await server.transformIndexHtml('/__test', html))
})

server.middlewares.stack.unshift(server.middlewares.stack.pop())

await server.listen()
