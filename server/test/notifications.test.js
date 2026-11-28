const test = require('node:test');

const assert = require('node:assert/strict');

const { buildBookingEmail, classifySendError, createNotificationWorker, startNotificationWorker } = require('../notifications');

function payload(eventType = 'booking.submitted') {
    return {
        schemaVersion: 1,
        eventType,
        request: {
            reference: 'REQ-TEST', subject: 'Chem 16', purpose: '<script>plain text</script>',
            pickupDate: '2026-11-30', returnDate: '2026-12-01', staffNotes: 'Partial allocation',
            denialReason: 'Unavailable',
            items: [{ name: 'Ethanol', requested: 12550, approved: 10000, quantityScale: 100, unit: 'mL' }],
        },
    };
}

function fixture(options = {}) {
    const calls = [];

    const sent = [];

    const delivery = { id: 'delivery', claimToken: 'claim', recipientEmail: 'test@example.invalid', attemptCount: 1, payload: payload() };

    const supabase = { rpc(name, args) {
        calls.push({ name, args });

        return { abortSignal: async () => {
            if (options.databaseFailure === name) {
                return { error: { message: 'Sensitive database details' } };
            }

            return { data: name === 'claim_notification' ? options.empty ? null : options.delivery ?? delivery : options.saved ?? true };
        } };
    } };

    const transport = { async sendMail(message) {
        sent.push(message);

        if (options.sendError) {
            throw options.sendError;
        }

        return options.sendResult ?? { accepted: ['test@example.invalid'], messageId: '<test-message>' };
    } };

    const worker = createNotificationWorker({ supabase, transport, sender: 'sender@example.invalid' });

    return { worker, calls, sent };
}

test('booking templates use original quantities, separate approval from readiness and preserve denial reasons', () => {
    assert.match(buildBookingEmail(payload()).text, /125.5 mL/);

    assert.match(buildBookingEmail(payload('booking.approved')).text, /100 mL/);

    assert.match(buildBookingEmail(payload('booking.approved')).text, /Wait for a ready-for-pickup notification/);

    assert.match(buildBookingEmail(payload('booking.denied')).text, /Reason: Unavailable/);

    assert.match(buildBookingEmail(payload('booking.ready')).text, /ready for pickup from the laboratory/);

    assert.throws(() => buildBookingEmail(payload('unknown')), /INVALID/);
});

test('worker saves acceptance only after SMTP accepts and never treats it as inbox delivery', async () => {
    const { worker, calls, sent } = fixture();

    await worker.runOnce();

    assert.equal(sent.length, 1);

    assert.deepEqual(sent[0].to, { address: 'test@example.invalid' });

    assert.equal(sent[0].html, undefined);

    assert.deepEqual(calls[1], { name: 'finish_notification', args: {
        p_id: 'delivery', p_claim_token: 'claim', p_status: 'accepted', p_message_id: '<test-message>', p_error_code: null,
    } });
});

test('temporary rejection retries but an ambiguous timeout stays uncertain', async () => {
    for (const [sendError, expected] of [
        [{ responseCode: 451 }, 'failed'], [{ responseCode: 550 }, 'cancelled'],
        [{ code: 'EAUTH' }, 'cancelled'], [{ code: 'ETIMEDOUT' }, 'uncertain'],
    ]) {
        const { worker, calls } = fixture({ sendError });

        await worker.runOnce();

        assert.equal(calls[1].args.p_status, expected);
    }

    assert.equal(classifySendError({ code: 'EDNS' }).status, 'failed');
});

test('idle polls and failed claims never send mail, and unconfirmed acceptance is held', async () => {
    for (const options of [{ empty: true }, { databaseFailure: 'claim_notification' }]) {
        const { worker, sent } = fixture(options);

        await worker.runOnce();

        assert.equal(sent.length, 0);
    }

    const { worker, calls } = fixture({ sendResult: { accepted: [], messageId: '<maybe>' } });

    await worker.runOnce();

    assert.equal(calls[1].args.p_status, 'uncertain');
});

test('concurrent local polls share one operation and stopping prevents further sends', async () => {
    const { worker, calls, sent } = fixture();

    await Promise.all([worker.runOnce(), worker.runOnce(), worker.runOnce()]);

    assert.equal(sent.length, 1);

    assert.equal(calls.length, 2);

    await worker.stop();

    await worker.runOnce();

    assert.equal(sent.length, 1);
});

test('automatic sending is opt-in and enabled workers require a server secret', () => {
    assert.equal(startNotificationWorker({}), null);

    assert.throws(() => startNotificationWorker({ EMAIL_WORKER_ENABLED: 'true' }), /SUPABASE_SECRET_KEY/);
});
