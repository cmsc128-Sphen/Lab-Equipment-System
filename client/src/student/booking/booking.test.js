import test from 'node:test'
import assert from 'node:assert/strict'
import { bookingPayload, isUncertainFailure, manilaToday, recheckErrors, reconcileDraft, refreshDraft, sameBookingContent, validateBooking } from './booking.js'
import { createRequestSubmitter } from '../../services/bookingRequests.js'
import { readBookingDraft, writeBookingDraft } from '../inventoryCart.js'

const form = { studentId: '2026-00001', subject: 'Chemistry 16', purpose: 'Research', borrowDate: '2026-11-01', returnDate: '2026-11-02' }
const equipment = { id: 'beaker', name: 'Beaker', category: 'equipment', quantity: '2', unit: 'pcs', available: 3 }
const chemical = { id: 'salt', name: 'Salt', category: 'chemical', quantity: '0.25', unit: 'g', available: 20 }
const validate = (fields = form, items = [equipment, chemical]) => validateBooking(fields, items, '2026-10-30')

test('current rationing caps apply to requested quantities without changing actual stock availability', () => {
  const rationed = { ...equipment, quantity: '3', available: 5, isRationed: true, rationLimit: 200 }

  assert.match(validate(form, [rationed])['item-beaker'], /Maximum 2 pcs/)

  assert.equal(validate(form, [{ ...rationed, quantity: '2' }])['item-beaker'], undefined)

  assert.equal(validate(form, [{ ...rationed, isRationed: false }])['item-beaker'], undefined)

  assert.equal(validate(form, [{ ...rationed, rationLimit: null }])['item-beaker'], undefined)
})

test('accepts whole pcs and up to two-decimal measured quantities', () => {
  assert.deepEqual(validate(), {})
  assert.deepEqual(validate(form, [{ ...chemical, quantity: '0.1' }, { ...chemical, id: 'water', quantity: '19.99' }]), {})
})

test('borrower identity is not validated from the form; it comes from the profile', () => {
  assert.deepEqual(validate({ ...form, studentId: ' ' }), {})
})

test('quantity precision follows the unit, not the item category', () => {
  assert.ok(validate(form, [{ ...chemical, quantity: '0.001' }])['item-salt'])
  assert.ok(validate(form, [{ ...chemical, quantity: '1.255' }])['item-salt'])
  assert.ok(validate(form, [{ ...chemical, unit: 'pcs', quantity: '1.5' }])['item-salt'])
  assert.deepEqual(validate(form, [{ ...chemical, unit: 'pcs', quantity: '2' }]), {})
})

test('rejects empty forms, past/reversed dates and nonexistent calendar dates', () => {
  assert.ok(validate({ ...form, purpose: '' }).purpose)
  assert.ok(validate({ ...form, purpose: 'Other', purposeOther: ' ' }).purposeOther)
  assert.deepEqual(validate({ ...form, purpose: 'Other', purposeOther: 'Science fair' }), {})
  assert.ok(validate({ ...form, borrowDate: '2026-10-29' }).borrowDate)
  assert.ok(validate({ ...form, returnDate: '2026-10-31' }).returnDate)
  assert.ok(validate({ ...form, borrowDate: '2026-02-30' }).borrowDate)
  assert.ok(validate({ ...form, borrowDate: '' }).borrowDate)
})

test('Manila today advances at Philippine midnight, including the new year', () => {
  assert.equal(manilaToday(new Date('2026-11-30T15:59:59Z')), '2026-11-30')
  assert.equal(manilaToday(new Date('2026-11-30T16:00:00Z')), '2026-12-01')
  assert.equal(manilaToday(new Date('2026-12-31T16:00:00Z')), '2027-01-01')
})

test('booking date rules use the Manila calendar date', () => {
  const today = manilaToday(new Date('2026-11-30T16:30:00Z'))
  const validateDates = (borrowDate, returnDate) => validateBooking({ ...form, borrowDate, returnDate }, [equipment], today)

  assert.deepEqual(validateDates('2026-11-30', '2026-12-01'), { borrowDate: 'Borrowing date cannot be in the past.' })
  assert.deepEqual(validateDates('2026-12-01', '2026-12-01'), {})
  assert.deepEqual(validateDates('2026-12-01', '2026-11-30'), { returnDate: 'Return date must be on or after borrowing date.' })
  assert.deepEqual(validateDates('2026-02-30', '2026-13-01'), {
    borrowDate: 'Choose a valid borrowing date.',
    returnDate: 'Choose a valid return date.',
  })
})

test('rejects empty selection, duplicate items and invalid quantities', () => {
  assert.ok(validate(form, []).items)
  assert.ok(validate(form, [equipment, equipment]).items)
  for (const quantity of ['', '0', '-1', '1.5', '4', 'Infinity', 'abc']) {
    assert.ok(validate(form, [{ ...equipment, quantity }])['item-beaker'], quantity)
  }
  assert.ok(validate(form, [{ ...chemical, quantity: '21' }])['item-salt'])
})

test('quantity feedback names the specific problem', () => {
  const message = (quantity, item = equipment) => validate(form, [{ ...item, quantity }])[`item-${item.id}`]
  assert.equal(message(''), 'Enter a quantity.')
  assert.equal(message('  '), 'Enter a quantity.')
  assert.equal(message('Infinity'), 'Enter a valid number.')
  assert.equal(message('abc'), 'Enter a valid number.')
  assert.equal(message('0'), 'Enter a quantity greater than zero.')
  assert.equal(message('-2'), 'Enter a quantity greater than zero.')
  assert.equal(message('1.5'), 'Quantities in pcs must be whole numbers.')
  assert.equal(message('0.125', chemical), 'Use at most 2 decimal places.')
  assert.equal(message('4'), 'Only 3 pcs currently available.')
})

test('missing and invalid fields each get their own message', () => {
  const errors = validate({ studentId: '', subject: ' ', purpose: '', borrowDate: '2026-13-01', returnDate: '' }, [])
  assert.deepEqual(errors, {
    subject: 'Enter your subject.',
    purpose: 'Choose the purpose of your request.',
    borrowDate: 'Choose a valid borrowing date.',
    returnDate: 'Choose a valid return date.',
    items: 'Select at least one item.',
  })
})

test('correcting a field clears only the errors that no longer apply', () => {
  const today = '2026-10-30'
  const bad = { ...form, subject: '', purpose: 'Other', purposeOther: '', borrowDate: '2026-11-05', returnDate: '2026-11-02' }
  const errors = validateBooking(bad, [equipment], today)
  assert.deepEqual(Object.keys(errors).sort(), ['purposeOther', 'returnDate', 'subject'])
  // Switching away from Other drops its hidden error; the others stay.
  assert.deepEqual(Object.keys(recheckErrors(errors, { ...bad, purpose: 'Thesis' }, [equipment], today)).sort(), ['returnDate', 'subject'])
  // Moving the borrow date earlier fixes the return-date error without touching the return field.
  assert.deepEqual(Object.keys(recheckErrors(errors, { ...bad, borrowDate: '2026-11-01' }, [equipment], today)).sort(), ['purposeOther', 'subject'])
  // Errors that were not shown are not added while typing.
  assert.deepEqual(recheckErrors({}, bad, [], today), {})
  // Item errors update with the item and clear when it is removed.
  const itemErrors = validateBooking(form, [{ ...equipment, quantity: '0' }], today)
  assert.equal(recheckErrors(itemErrors, form, [{ ...equipment, quantity: '9' }], today)['item-beaker'], 'Only 3 pcs currently available.')
  assert.deepEqual(recheckErrors(itemErrors, form, [chemical], today), {})
})

test('builds a trimmed payload with integer-hundredth quantities and no borrower or unit fields', () => {
  const payload = bookingPayload({ ...form, subject: ' Chemistry 16 ' }, [equipment, chemical])
  assert.equal(payload.subject, 'Chemistry 16')
  assert.equal(bookingPayload({ ...form, purpose: 'Other', purposeOther: ' Science fair ' }, []).purpose, 'Science fair')
  assert.deepEqual(payload.items, [{ inventoryId: 'beaker', quantity: 200 }, { inventoryId: 'salt', quantity: 25 }])
  assert.equal(bookingPayload(form, [{ ...chemical, quantity: '25.5' }]).items[0].quantity, 2550)
  assert.equal(bookingPayload(form, [{ ...chemical, quantity: '0.29' }]).items[0].quantity, 29)
  assert.equal('borrower' in payload, false)
  assert.equal(bookingPayload(form, [equipment], 'key-1').submissionKey, 'key-1')
})

test('booking payload preserves date-only strings', () => {
  const payload = bookingPayload({ ...form, borrowDate: '2026-12-31', returnDate: '2027-01-01' }, [equipment], 'draft-key')
  assert.equal(payload.borrowDate, '2026-12-31')
  assert.equal(payload.returnDate, '2027-01-01')
})

test('refreshing a draft keeps quantities, updates stock and drops missing items', () => {
  const inventory = [{ id: 'beaker', name: 'Beaker 250 mL', category: 'equipment', categoryName: 'Glassware', unit: 'pcs', available: 1 }]
  const { items, removed } = refreshDraft([equipment, chemical], inventory)
  assert.deepEqual(items, [{ ...inventory[0], quantity: '2' }])
  assert.deepEqual(removed, [chemical])
  assert.ok(validateBooking(form, items, '2026-10-30')['item-beaker'], 'stale quantity is checked against current stock')
})

test('an empty inventory ends a stock check and removes every draft item', () => {
  assert.deepEqual(reconcileDraft(form, [equipment, chemical], [], true), {
    items: [],
    errors: {},
    failure: 'No longer available, removed from your request: Beaker, Salt. Stock was updated. Check your items, then submit again.',
  })
})

test('an empty inventory outside a stock check only reports the removed items', () => {
  assert.deepEqual(reconcileDraft(form, [equipment, chemical], [], false), {
    items: [],
    errors: null,
    failure: 'No longer available, removed from your request: Beaker, Salt.',
  })
})

test('a stock check reports removed items and quantity errors against live stock', () => {
  const liveBeaker = { ...equipment, available: 1 }
  assert.deepEqual(reconcileDraft(form, [equipment, chemical], [liveBeaker], true), {
    items: [liveBeaker],
    errors: { 'item-beaker': 'Only 1 pcs currently available.' },
    failure: 'No longer available, removed from your request: Salt. Stock changed for the items below. Lower the quantities, then submit again.',
  })
})

test('reconciling again leaves form values and entered quantity strings intact', () => {
  const fields = { ...form }
  const draft = [{ ...equipment, quantity: '02' }, { ...chemical, quantity: '0.25' }]
  const first = reconcileDraft(fields, draft, [equipment, chemical], true)
  const retried = reconcileDraft(fields, first.items, [{ ...equipment, available: 4 }, chemical], true)

  assert.deepEqual(fields, form)
  assert.deepEqual(first.items.map((item) => item.quantity), ['02', '0.25'])
  assert.deepEqual(retried.items.map((item) => item.quantity), ['02', '0.25'])
  assert.equal(retried.items[0].available, 4)
})

test('an unchanged inventory outside a stock check leaves feedback intact', () => {
  const items = [equipment, chemical]
  assert.deepEqual(reconcileDraft(form, items, items, false), {
    items,
    errors: null,
    failure: null,
  })
})

test('API adapter uses the current access token and returns the confirmed response', async () => {
  let sent
  const submit = createRequestSubmitter({ endpoint: '/agreed-endpoint', getAccessToken: async () => 'test-token', fetchImpl: async (url, options) => {
    sent = { url, ...options }
    return new Response(JSON.stringify({ reference: 'REQ-1', status: 'Pending' }), { status: 201 })
  } })
  assert.deepEqual(await submit(bookingPayload(form, [equipment])), { reference: 'REQ-1', status: 'Pending' })
  assert.equal(sent.headers.Authorization, 'Bearer test-token')
  assert.equal(sent.method, 'POST')
})

test('API adapter rejects missing/expired sessions and surfaces server validation', async () => {
  const missing = createRequestSubmitter({ endpoint: '/requests', getAccessToken: async () => null, fetchImpl: () => assert.fail('must not call server') })

  await assert.rejects(missing({}), /session has expired/)

  // A coded stock rejection keeps the server's message and code.
  const backend = createRequestSubmitter({ endpoint: '/api/bookings', getAccessToken: async () => 'token', fetchImpl: async () => new Response(JSON.stringify({ error: { code: 'BOOKING_STOCK_EXCEEDED', message: 'An item no longer has enough stock.' } }), { status: 409 }) })

  await assert.rejects(backend({}), { code: 'BOOKING_STOCK_EXCEEDED', message: 'An item no longer has enough stock.' })
})

test('gateway and service errors without a server code tell students to wait and check status', async () => {
  // Proxies can return an empty body, HTML, or JSON with no booking error code.
  for (const [status, contentType, body] of [
    [502, 'text/plain', ''],
    [503, 'application/json', JSON.stringify({ error: { message: 'Unavailable' } })],
    [504, 'text/html', '<html>'],
  ]) {
    const submit = createRequestSubmitter({ endpoint: '/api/bookings', getAccessToken: async () => 'token', fetchImpl: async () => new Response(body, { status, headers: { 'Content-Type': contentType } }) })

    await assert.rejects(submit({}), {
      code: 'SERVICE_UNAVAILABLE',
      message: "The booking service didn't respond. It may be restarting. Your entries are kept. Wait a moment, then select Check request status. Your request won't be saved twice.",
    }, `HTTP ${status}`)
  }
})

test('other errors without a server code leave the save outcome unresolved', async () => {
  // A message on its own does not establish that the booking was rejected.
  for (const [status, contentType, body] of [
    [500, 'text/html', '<html>'],
    [422, 'application/json', JSON.stringify({ message: 'Not enough stock' })],
  ]) {
    const submit = createRequestSubmitter({ endpoint: '/api/bookings', getAccessToken: async () => 'token', fetchImpl: async () => new Response(body, { status, headers: { 'Content-Type': contentType } }) })

    await assert.rejects(submit({}), {
      code: 'REQUEST_FAILED',
      message: "We couldn't confirm whether your request was saved. Your entries are kept. Select Check request status. It won't be saved twice.",
    }, `HTTP ${status}`)
  }
})

test('failures carry a code so the page can offer retry, sign-in or a stock recheck', async () => {
  const submitter = (fetchImpl, getAccessToken = async () => 'token') => createRequestSubmitter({ endpoint: '/api/bookings', getAccessToken, fetchImpl })
  const code = async (submit) => { try { await submit({}) } catch (error) { return error.code } }

  // Network failure, including a timeout, keeps the retry message.
  assert.equal(await code(submitter(async () => { throw new TypeError('Failed to fetch') })), 'NETWORK')
  await assert.rejects(submitter(async () => { throw new TypeError('Failed to fetch') })({}), {
    message: "Could not reach the server. Your entries are kept. Select Check request status. Your request won't be saved twice.",
  })

  // Expired session: missing token, failing token refresh, or a 401.
  assert.equal(await code(submitter(() => assert.fail(), async () => null)), 'SESSION_EXPIRED')
  assert.equal(await code(submitter(() => assert.fail(), async () => { throw new Error('refresh failed') })), 'SESSION_EXPIRED')

  await assert.rejects(submitter(async () => new Response('{}', { status: 401 }))({}), {
    code: 'SESSION_EXPIRED',
    message: 'Your session has expired. Sign in again, then submit. Your entries are kept.',
  })

  // Changed stock keeps the server's code.
  assert.equal(await code(submitter(async () => new Response(JSON.stringify({ error: { code: 'BOOKING_STOCK_EXCEEDED', message: 'x' } }), { status: 409 }))), 'BOOKING_STOCK_EXCEEDED')
  // A success whose body is lost is uncertain, not a failure the student should abandon.
  assert.equal(await code(submitter(async () => new Response('not json', { status: 201 }))), 'UNCERTAIN')
})

test('every attempt carries a timeout signal and the same key is resent on retry', async () => {
  const sent = []
  const submit = createRequestSubmitter({ endpoint: '/api/bookings', getAccessToken: async () => 'token', fetchImpl: async (_url, options) => {
    sent.push(options)
    if (sent.length === 1) throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify({ reference: 'REQ-1', status: 'Pending' }), { status: 200 })
  } })
  const payload = bookingPayload(form, [equipment], 'draft-key')
  await assert.rejects(submit(payload))
  assert.equal((await submit(payload)).reference, 'REQ-1')
  assert.ok(sent.every((options) => options.signal instanceof AbortSignal))
  assert.deepEqual(sent.map((options) => JSON.parse(options.body).submissionKey), ['draft-key', 'draft-key'])

  // Transport attempts get distinct trace IDs while the database idempotency key stays fixed.
  assert.match(sent[0].headers['X-Request-ID'], /^[0-9a-f-]{36}$/i)

  assert.notEqual(sent[0].headers['X-Request-ID'], sent[1].headers['X-Request-ID'])
})

test('only booking rejections establish a definite outcome', () => {
  for (const [code, expected] of [
    ['NETWORK', true],
    ['UNCERTAIN', true],
    ['SERVICE_UNAVAILABLE', true],
    ['SUBMISSION_UNAVAILABLE', true],
    ['REQUEST_FAILED', true],
    ['', true],
    [undefined, true],
    ['SESSION_EXPIRED', true],
    ['BOOKING_STOCK_EXCEEDED', false],
    ['BOOKING_SUBMISSION_CONFLICT', false],
  ]) {
    assert.equal(isUncertainFailure(code), expected, String(code))
  }
})

test('reopening after a lost response sends the same request body and returns the original reference', async () => {
  const values = new Map()
  const storage = {
    getItem(key) { return values.get(key) ?? null },
    setItem(key, value) { values.set(key, value) },
  }
  const userId = 'student-a'
  const fields = { subject: ' Chemistry 16 ', purpose: 'Other', purposeOther: ' Science fair ', borrowDate: form.borrowDate, returnDate: form.returnDate }
  const submissionKey = 'draft-key'
  const attempt = bookingPayload(fields, [equipment, chemical], submissionKey)
  let firstBody
  const submitter = (fetchImpl) => createRequestSubmitter({ endpoint: '/api/bookings', getAccessToken: async () => 'token', fetchImpl })
  const submit = submitter(async (_url, { body }) => {
    firstBody = body
    throw new TypeError('Failed to fetch')
  })

  writeBookingDraft(userId, { form: fields, submissionKey, attempt }, storage)
  await assert.rejects(submit(attempt), { code: 'NETWORK' })

  const reopened = readBookingDraft(userId, storage)
  const result = { reference: 'REQ-1', status: 'Pending' }
  let retryBody
  const retry = submitter(async (_url, { body }) => {
    retryBody = body
    return new Response(JSON.stringify(result), { status: 200 })
  })

  assert.deepEqual(await retry(reopened.attempt), result)
  assert.equal(retryBody, firstBody)
  assert.equal(JSON.parse(retryBody).submissionKey, submissionKey)
})

test('a reused key with changed details surfaces the server conflict code', async () => {
  const submit = createRequestSubmitter({ endpoint: '/api/bookings', getAccessToken: async () => 'token', fetchImpl: async () => new Response(JSON.stringify({ error: { code: 'BOOKING_SUBMISSION_CONFLICT', message: 'This submission key was already used for a different request.' } }), { status: 409 }) })
  await assert.rejects(submit({}), (error) => error.code === 'BOOKING_SUBMISSION_CONFLICT')
})

test('the request submitter accepts PUT and an endpoint selected from the payload', async () => {
  const payload = { operationId: 'test-operation', subject: 'Revised subject' }
  const submit = createRequestSubmitter({
    method: 'PUT',
    endpoint: (body) => `/api/bookings/${body.operationId}`,
    getAccessToken: async () => 'test-token',
    fetchImpl: async (url, options) => {
      assert.equal(url, '/api/bookings/test-operation')
      assert.equal(options.method, 'PUT')
      assert.equal(options.body, JSON.stringify(payload))
      return Response.json({ reference: 'REQ-TEST', status: 'Pending' })
    },
  })

  assert.deepEqual(await submit(payload), { reference: 'REQ-TEST', status: 'Pending' })
})

test('unchanged revisions compare trimmed text, custom purpose and item quantities independent of order', () => {
  const payload = bookingPayload({ ...form, purpose: 'Other', purposeOther: ' Custom purpose ' }, [equipment, chemical], 'edit-key')
  const request = {
    ...form,
    subject: ` ${form.subject} `,
    purpose: ' Custom purpose ',
    items: [{ itemId: chemical.id, quantity: 25 }, { itemId: equipment.id, quantity: 200 }],
  }

  assert.equal(sameBookingContent(payload, request), true)
  assert.equal(sameBookingContent({ ...payload, subject: ' Changed subject ' }, request), false)
  assert.equal(sameBookingContent({ ...payload, purpose: 'Research' }, request), false)
  assert.equal(sameBookingContent({ ...payload, items: [{ ...payload.items[0], quantity: 300 }, payload.items[1]] }, request), false)
})


test('quota and rationing rejections preserve the payload and expose actionable retry feedback', async () => {
    const sent = []

    const payload = bookingPayload(form, [equipment], 'quota-draft-key')

    const submit = createRequestSubmitter({
        endpoint: '/api/bookings',
        getAccessToken: async () => 'student-token',
        fetchImpl: async (_url, options) => {
            sent.push(JSON.parse(options.body))

            if (sent.length === 1) return Response.json({ error: {
                code: 'SUBMISSION_RATE_LIMITED', message: 'Try again in 10 minutes. Your entries are kept.',
                retryAfterSeconds: 600,
            } }, { status: 429 })

            return Response.json({ reference: 'REQ-QUOTA', status: 'Pending' })
        },
    })

    // A known transactional quota rejection does not erase the form or replace its key.
    await assert.rejects(submit(payload), { code: 'SUBMISSION_RATE_LIMITED', message: 'Try again in 10 minutes. Your entries are kept.' })

    assert.equal(isUncertainFailure('SUBMISSION_RATE_LIMITED'), false)

    assert.equal(isUncertainFailure('RATION_LIMIT_EXCEEDED'), false)

    assert.equal((await submit(payload)).reference, 'REQ-QUOTA')

    assert.deepEqual(sent, [payload, payload])
})
