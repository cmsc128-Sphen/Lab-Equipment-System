const nodemailer = require('nodemailer');

function createGmailTransport(env = process.env) {
    const email = env.EMAIL?.trim();

    const password = env.APP_PASSWORD?.replace(/\s/g, '');

    if (!email || !/^[^@\s<>]+@[^@\s<>]+$/.test(email) || !password) {
        throw new Error('Set EMAIL and APP_PASSWORD in server/.env.');
    }

    return nodemailer.createTransport({
        service: 'gmail',
        auth: { user: email, pass: password },
        connectionTimeout: 15000,
        greetingTimeout: 15000,
        socketTimeout: 45000,
        disableFileAccess: true,
        disableUrlAccess: true,
        logger: false,
        debug: false,
    });
}

function classifySendError(error) {
    const responseCode = Number(error.responseCode);

    // Explicit SMTP rejection means the message was not accepted; only temporary rejections retry.
    if (responseCode >= 400 && responseCode < 500) {
        return { status: 'failed', code: 'SMTP_TEMPORARY_REJECTION' };
    }

    if (responseCode >= 500 && responseCode < 600 || error.code === 'EAUTH') {
        return { status: 'cancelled', code: 'SMTP_REJECTED' };
    }

    if (['EDNS', 'ECONNECTION'].includes(error.code)) {
        return { status: 'failed', code: 'SMTP_CONNECTION_FAILED' };
    }

    // Socket/time-out failures can happen after acceptance. Hold them for manual reconciliation.
    return { status: 'uncertain', code: 'SMTP_OUTCOME_UNCERTAIN' };
}


module.exports = { createGmailTransport, classifySendError };
