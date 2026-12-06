const test = require('node:test');

const assert = require('node:assert/strict');

const { buildBookingEmail, emailAppUrl, classifySendError, createNotificationWorker, startNotificationWorker } = require('../notifications');

function payload(eventType = 'booking.submitted') {
    return {
        schemaVersion: 1,
        eventType,
        request: {
            id: '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc',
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

    const worker = createNotificationWorker({
        supabase, transport, sender: 'sender@example.invalid', appUrl: 'https://les.example.com',
        pickupInstructions: 'Collect from the lab desk, 9 AM to 4 PM. Bring your university ID.',
    });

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

test('decision links contain only the request ID on the configured website and require owner sign-in', () => {
    // The link identifies a booking; it does not grant access or carry a session.
    for (const event of ['booking.approved', 'booking.denied']) {
        const message = buildBookingEmail(payload(event), 'https://les.example.com');

        assert.match(message.text, /https:\/\/les.example.com\/student\/requests\/94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc/);

        assert.match(message.text, /Sign in with the account that submitted/);

        assert.doesNotMatch(message.text, /access_token|claimToken|test-token/);
    }

    assert.throws(() => buildBookingEmail({ ...payload('booking.denied'), request: { ...payload().request, denialReason: '' } }), /INVALID/);
});

test('website URL configuration blocks unsafe origins and requires an explicit production origin', () => {
    assert.equal(emailAppUrl({}), 'http://localhost:5173');

    assert.equal(emailAppUrl({ EMAIL_APP_URL: 'https://les.example.com/' }), 'https://les.example.com');

    for (const configured of ['javascript:alert(1)', 'http://les.example.com', 'https://user:password@les.example.com',
        'https://les.example.com/path', 'https://les.example.com/?token=secret', 'https://les.example.com/#token']) {
        assert.throws(() => emailAppUrl({ EMAIL_APP_URL: configured }));
    }

    assert.throws(() => emailAppUrl({ NODE_ENV: 'production' }));
});

test('queued decisions reach Gmail with the configured link and their committed allocations or denial reason', async () => {
    for (const event of ['booking.approved', 'booking.denied']) {
        // Use an outbox snapshot with different requested and approved amounts.
        const delivery = {
            id: 'decision-delivery', claimToken: 'claim', recipientEmail: 'owner@example.invalid',
            attemptCount: 1, payload: payload(event),
        };

        const { worker, sent, calls } = fixture({ delivery });

        await worker.runOnce();

        assert.equal(sent.length, 1);

        assert.deepEqual(sent[0].to, { address: 'owner@example.invalid' });

        assert.match(sent[0].text, /View your request: https:\/\/les.example.com\/student\/requests\//);

        assert.match(sent[0].text, event === 'booking.approved' ? /Approved allocations:\n- Ethanol: 100 mL/ : /Reason: Unavailable/);

        assert.equal(calls[1].args.p_status, 'accepted');
    }
});

test('a malformed decision link is quarantined without sending an email', async () => {
    const invalid = payload('booking.approved');

    invalid.request.id = '../another-page?token=secret';

    const { worker, sent, calls } = fixture({ delivery: {
        id: 'decision-delivery', claimToken: 'claim', recipientEmail: 'owner@example.invalid',
        attemptCount: 1, payload: invalid,
    } });

    await worker.runOnce();

    assert.equal(sent.length, 0);

    assert.equal(calls[1].args.p_status, 'cancelled');

    assert.equal(calls[1].args.p_error_code, 'NOTIFICATION_PAYLOAD_INVALID');
});

test('Ready emails show prepared quantities, configured instructions and the owned request link', async () => {
    // Readiness has its own message; it uses allocated stock rather than the larger original request.
    const delivery = {
        id: 'ready-delivery', claimToken: 'claim', recipientEmail: 'owner@example.invalid',
        attemptCount: 1, payload: payload('booking.ready'),
    };

    const { worker, sent, calls } = fixture({ delivery });

    await worker.runOnce();

    assert.equal(sent.length, 1);

    assert.match(sent[0].subject, /Booking ready for pickup/);

    assert.match(sent[0].text, /Prepared allocations:\n- Ethanol: 100 mL/);

    assert.doesNotMatch(sent[0].text, /125.5 mL|Wait for a ready-for-pickup notification/);

    assert.match(sent[0].text, /Collect from the lab desk, 9 AM to 4 PM. Bring your university ID./);

    assert.match(sent[0].text, /View your request: https:\/\/les.example.com\/student\/requests\//);

    assert.equal(calls[1].args.p_status, 'accepted');
});

test('collection instructions stay out of approval emails and malformed Ready payloads are rejected', () => {
    const instructions = 'Collect from Room 123.';

    assert.doesNotMatch(buildBookingEmail(payload('booking.approved'), 'https://les.example.com', instructions).text,
        /Collection instructions:|Room 123/);

    const invalid = payload('booking.ready');

    invalid.request.id = '../another-request';

    assert.throws(() => buildBookingEmail(invalid), /NOTIFICATION_PAYLOAD_INVALID/);

    assert.throws(() => buildBookingEmail(payload('booking.ready'), 'https://les.example.com', 'x'.repeat(2001)),
        /PICKUP_INSTRUCTIONS/);
});

test('a rejected Ready email records a retryable delivery without repeating its booking transition', async () => {
    // The worker may finish a delivery; it must never call the booking or stock mutation again.
    const { worker, calls, sent } = fixture({
        delivery: { id: 'ready-delivery', claimToken: 'claim', recipientEmail: 'owner@example.invalid',
            attemptCount: 1, payload: payload('booking.ready') },
        sendError: { deliveryOutcome: { status: 'failed', code: 'GMAIL_API_RATE_LIMITED' } },
    });

    await worker.runOnce();

    assert.equal(sent.length, 1);

    assert.deepEqual(calls.map(({ name }) => name), ['claim_notification', 'finish_notification']);

    assert.equal(calls[1].args.p_status, 'failed');

    assert.equal(calls[1].args.p_error_code, 'GMAIL_API_RATE_LIMITED');
});

test('staff booking alerts include a protected link and requested quantities on the configured website', async () => {
    const { worker, sent } = fixture();

    await worker.runOnce();

    assert.match(sent[0].text, /Review booking: https:\/\/les.example.com\/inventory\/admin\?request=94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc/);

    assert.match(sent[0].text, /125.5 mL/);

    assert.match(sent[0].text, /Sign in with an authorized staff account/);

    assert.doesNotMatch(sent[0].text, /access_token|claimToken/);
});

test('worker saves acceptance only after Gmail accepts and never treats it as inbox delivery', async () => {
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
        [{ deliveryOutcome: { status: 'failed', code: 'GMAIL_API_RATE_LIMITED' } }, 'failed'],
        [{ deliveryOutcome: { status: 'cancelled', code: 'GMAIL_API_REJECTED' } }, 'cancelled'],
        [{ deliveryOutcome: { status: 'failed', code: 'GMAIL_AUTH_UNAVAILABLE' } }, 'failed'],
        [{ code: 'ETIMEDOUT' }, 'uncertain'],
    ]) {
        const { worker, calls } = fixture({ sendError });

        await worker.runOnce();

        assert.equal(calls[1].args.p_status, expected);
    }

    assert.equal(classifySendError({ code: 'UNKNOWN' }).status, 'uncertain');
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

test('bounded batches drain eligible work, stop at idle and share concurrent polls', async () => {
    const pending = Array.from({ length: 3 }, (_, index) => ({ id: `delivery-${index}`, claimToken: `claim-${index}`,
        recipientEmail: 'test@example.invalid', attemptCount: 1, payload: payload() }));

    const acknowledged = [];

    const sent = [];

    const worker = createNotificationWorker({ batchSize: 2, sender: 'sender@example.invalid',
        supabase: { rpc(name, args) {
            return { abortSignal: async () => {
                if (name === 'claim_notification') return { data: pending.shift() ?? null };

                acknowledged.push(args.p_id);

                return { data: true };
            } };
        } },
        transport: { async sendMail(message) {
            sent.push(message.messageId);

            return { accepted: ['test@example.invalid'], messageId: message.messageId };
        } },
    });

    // Repeated timer/manual polls must not race inside a single process.
    const first = worker.runBatch();

    assert.equal(worker.runBatch(), first);

    assert.deepEqual(await first, { processed: 2, failed: false });

    assert.equal(pending.length, 1);

    assert.deepEqual(await worker.runBatch(), { processed: 1, failed: false });

    assert.equal(sent.length, 3);

    assert.equal(new Set(sent).size, 3);

    assert.deepEqual(acknowledged, ['delivery-0', 'delivery-1', 'delivery-2']);

    await worker.stop();
});

test('stopping during Gmail delivery waits for durable acknowledgement and does not claim the next queued message', async () => {
    let accept;

    const waiting = new Promise((resolve) => { accept = resolve; });

    let started;

    const sending = new Promise((resolve) => { started = resolve; });

    const calls = [];

    const worker = createNotificationWorker({ sender: 'sender@example.invalid',
        supabase: { rpc(name) {
            calls.push(name);

            return { abortSignal: async () => ({ data: name === 'claim_notification'
                ? { id: 'one', claimToken: 'claim', recipientEmail: 'test@example.invalid', attemptCount: 1, payload: payload() } : true }) };
        } },
        transport: { async sendMail() {
            started();

            await waiting;

            return { accepted: ['test@example.invalid'], messageId: '<one>' };
        }, close() { calls.push('close'); } },
    });

    const batch = worker.runBatch();

    await sending;

    const stopping = worker.stop();

    assert.equal(worker.stop(), stopping);

    assert.deepEqual(calls, ['claim_notification']);

    accept();

    await stopping;

    assert.deepEqual(await batch, { processed: 1, failed: false });

    assert.deepEqual(calls, ['claim_notification', 'finish_notification', 'close']);

    assert.deepEqual(await worker.runBatch(), { processed: 0, failed: false });
});

test('an acknowledgement failure stops the batch and reports failure without another send attempt', async () => {
    const { worker, sent, calls } = fixture({ databaseFailure: 'finish_notification' });

    const result = await worker.runBatch();

    assert.equal(result.failed, true);

    assert.equal(sent.length, 1);

    assert.deepEqual(calls.map((call) => call.name), ['claim_notification', 'finish_notification']);

    await worker.stop();
});

test('invalid batch and interval configuration fails before claiming or sending', () => {
    for (const config of [{ batchSize: 0 }, { batchSize: 101 }, { intervalMs: 0 }]) {
        assert.throws(() => createNotificationWorker(config), /bounded/);
    }
});
