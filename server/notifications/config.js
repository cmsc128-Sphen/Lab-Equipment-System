function emailAppUrl(env = process.env) {
    const configured = env.EMAIL_APP_URL || (env.NODE_ENV === 'production' ? '' : 'http://localhost:5173');

    let url;

    try {
        url = new URL(configured);
    } catch {
        throw new Error('Set EMAIL_APP_URL to the website origin.');
    }

    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
        || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
        throw new Error('EMAIL_APP_URL must be an HTTPS origin, or localhost for development.');
    }

    return url.origin;
}

module.exports = { emailAppUrl };
