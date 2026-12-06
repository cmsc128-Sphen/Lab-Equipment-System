import { test, expect, signInAs } from './fixtures.js'

const requestId = '11111111-1111-4111-8111-111111111111'

const reportId = '22222222-2222-4222-8222-222222222222'

const equipmentId = '33333333-3333-4333-8333-333333333333'

const chemicalId = '44444444-4444-4444-8444-444444444444'

const secondReportId = '66666666-6666-4666-8666-666666666666'

const clone = (value) => JSON.parse(JSON.stringify(value))

test('admin chemical corrections preserve their original usage version after response loss and reload', async ({ page }) => {
    const state = world()

    const usageId = '77777777-7777-4777-8777-777777777777'

    const usage = { id: usageId, request_item_id: chemicalId, unit: 'mL', qty_issued: 10000,
        active_revision_id: equipmentId, updated_at: '2026-12-04T02:00:00Z', created_at: '2026-12-04T02:00:00Z' }

    let revision = { id: equipmentId, usage_id: usageId, used: 8000, discarded: 2000, actor_id: equipmentId, reason: 'Initial measurement', created_at: '2026-12-04T02:00:00Z' }

    const attempts = []

    await mockHistory(page, state)

    await page.route(`**/api/admin/records/${requestId}/conditions*`, (route) => route.fulfill({ json: {
        requestId, at: null, damage: [], resolutions: [], usages: [usage], revisions: [revision], actors: state.record.actors, truncated: false,
    } }))

    await page.route(`**/api/admin/bookings/${requestId}/chemical-usage/${usageId}/corrections`, async (route) => {
        const body = route.request().postDataJSON()

        attempts.push(body)

        if (attempts.length === 1) {
            await route.abort('connectionreset')

            return
        }

        revision = { ...revision, used: body.used, discarded: body.discarded, reason: body.reason }

        await route.fulfill({ json: { ok: true, result: { requestId, usageId, operationId: body.operationId,
            updatedAt: '2026-12-04T03:00:00Z', replayed: true } } })
    })

    await signInAs(page, 'staff')

    await page.goto(`/staff/records/${requestId}`)

    await page.getByRole('button', { name: 'Correct chemical usage', exact: true }).click()

    await page.getByLabel('Used (mL)').fill('75')

    await page.getByLabel('Discarded (mL)').fill('25')

    await page.getByLabel('Reason for correction').fill('Verified actual disposal')

    await page.getByRole('button', { name: 'Review correction' }).click()

    await page.getByRole('button', { name: 'Confirm correction' }).click()

    await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible()

    await page.reload()

    await page.getByRole('button', { name: 'Check saved correction', exact: true }).click()

    await page.getByRole('dialog').getByRole('button', { name: 'Check saved correction', exact: true }).click()

    await expect(page.getByRole('dialog')).toHaveCount(0)

    expect(attempts).toHaveLength(2)

    expect(attempts[1]).toEqual(attempts[0])

    expect(attempts[0].expectedUpdatedAt).toBe(usage.updated_at)

    await page.evaluate(() => window.__setTestIdentity('lab-aid'))

    await expect(page.getByRole('button', { name: 'Correct chemical usage', exact: true })).toHaveCount(0)
})

function world() {
    const record = {
        id: requestId, request_no: 'REQ-STAFF-HISTORY', subject: 'Chem 16', purpose: 'Research',
        borrow_date: '2026-12-04', return_date: '2099-12-05', created_at: '2026-12-01T01:00:00Z', updated_at: '2026-12-04T01:00:00.123456Z', status: 'claimed',
        requester_snapshot: { name: 'Alex Reyes', id_number: '2024-00001', email: 'alex@example.invalid' },
        items: [
            { id: equipmentId, item_name: 'Beaker 250 mL', item_type: 'equipment', unit: 'pcs', quantity_scale: 100, qty_requested: 300, qty_approved: 300 },
            { id: chemicalId, item_name: 'Ethanol 95%', item_type: 'chemical', unit: 'mL', quantity_scale: 100, qty_requested: 10000, qty_approved: 10000 },
        ],
        activity: {
            fulfillments: [
                { request_item_id: equipmentId, is_returnable: true, qty_issued: 300, qty_returned_good: 0, qty_returned_damaged: 0, qty_outstanding: 300, qty_loss_resolved: 0, issued_at: '2026-12-04T01:00:00Z', issued_by: equipmentId },
                { request_item_id: chemicalId, is_returnable: false, qty_issued: 10000, qty_returned_good: 0, qty_returned_damaged: 0, qty_outstanding: 0, qty_loss_resolved: 0, issued_at: '2026-12-04T01:00:00Z', issued_by: equipmentId },
            ],
            chemicalUsages: [], inspections: [], latestInspectionAt: null, latestReturnAt: null, historyTruncated: false,
        },
        actors: [{ id: equipmentId, first_name: 'Alex', last_name: 'Cruz' }],
        events: [{ id: 'ready-event', event_type: 'booking.ready', created_at: '2026-12-03T06:00:00Z', payload: { actorId: equipmentId, occurredAt: '2026-12-03T06:00:00Z' } }],
        snapshots: [],
    }

    return { record, reports: [], attempts: [], saved: new Map(), snapshots: new Map(), revision: 2 }
}

async function mockHistory(page, state = world(), onInspection) {
    await page.route(`**/api/admin/bookings/${requestId}/missing?*`, (route) => {
        const query = new URL(route.request().url()).searchParams

        return route.fulfill({ json: { requestId, reference: state.record.request_no, updatedAt: state.record.updated_at,
            at: query.get('at'), page: Number(query.get('page')), limit: 20, total: 0, balances: [], incidents: [] } })
    })

    await page.route('**/api/admin/records?*', (route) => {
        const query = new URL(route.request().url()).searchParams

        const items = query.get('status') === 'active' && state.record.status === 'closed' ? [] : [state.record]

        return route.fulfill({ json: { items, total: items.length, page: Number(query.get('page')), limit: Number(query.get('limit')), truncated: false } })
    })

    await page.route(`**/api/admin/records/${requestId}*`, (route) => {
        const snapshot = new URL(route.request().url()).searchParams.get('snapshot')

        const record = clone(snapshot && snapshot !== 'checkout' ? state.snapshots.get(snapshot) ?? state.record : state.record)

        if (snapshot === 'checkout') {
            record.activity.fulfillments[0] = { ...record.activity.fulfillments[0], qty_returned_good: 0, qty_returned_damaged: 0, qty_outstanding: 300 }
            record.activity.inspections = []
            record.activity.chemicalUsages = []
            record.activity.latestReturnAt = null
            record.status = 'claimed'
        }

        record.snapshots = clone(state.record.snapshots)

        if (snapshot) record.snapshot = { key: snapshot, at: snapshot === 'checkout' ? '2026-12-04T01:00:00Z' : state.snapshots.get(snapshot)?.snapshot?.at ?? '2026-12-04T03:00:00Z' }

        return route.fulfill({ json: { record } })
    })

    function applyInspection(payload, id) {
        if (state.saved.has(payload.operationId)) return { ...state.saved.get(payload.operationId), replayed: true }

        const report = { id, return_no: `RET-${state.saved.size + 1}` }

        state.reports.push(report)

        const line = state.record.activity.fulfillments[0]

        line.qty_returned_good += payload.items[0].good
        line.qty_returned_damaged += payload.items[0].damaged
        line.qty_outstanding -= payload.items[0].good + payload.items[0].damaged
        report.status = 'inspected'
        state.revision += 1
        report.updated_at = `2026-12-04T0${state.revision}:00:00.123456Z`
        state.record.updated_at = report.updated_at
        state.record.status = line.qty_outstanding > 0 || !state.record.activity.chemicalUsages.length ? 'claimed' : 'closed'

        const inspection = { id: report.id, created_at: report.updated_at, inspected_by: equipmentId, notes: payload.notes,
            return_request: { return_no: report.return_no }, items: payload.items.map((item) => ({ return_item_id: item.requestItemId, unit: 'pcs',
                qty_good: item.good, qty_damaged: item.damaged, qty_not_received: 0, notes: item.notes })) }

        state.record.activity.inspections.unshift(inspection)
        state.record.activity.latestInspectionAt = report.updated_at
        state.record.activity.latestReturnAt = report.updated_at
        state.record.snapshots.unshift({ id: report.id, at: report.updated_at })
        state.snapshots.set(report.id, clone({ ...state.record, snapshot: { key: report.id, at: report.updated_at } }))

        const receipt = { requestId, returnId: report.id, operationId: payload.operationId, updatedAt: report.updated_at,
            inspectionId: report.id, bookingStatus: state.record.status, status: 'inspected', replayed: false }

        state.saved.set(payload.operationId, receipt)

        return receipt
    }

    await page.route('**/api/admin/bookings/*/returns', async (route) => {
        const payload = route.request().postDataJSON()

        state.attempts.push(clone(payload))

        const receipt = () => applyInspection(payload, state.saved.size ? secondReportId : reportId)

        if (onInspection) return onInspection(route, payload, receipt, state)

        return route.fulfill({ json: { ok: true, result: receipt() } })
    })

    await page.route(`**/api/admin/bookings/${requestId}/chemical-usage`, (route) => {
        const payload = route.request().postDataJSON()

        state.record.activity.chemicalUsages = [{ id: chemicalId, request_item_id: chemicalId, revision: { used: payload.items[0].used, discarded: payload.items[0].discarded } }]
        state.record.updated_at = '2026-12-04T04:00:00.123456Z'

        return route.fulfill({ json: { ok: true, result: { requestId, operationId: payload.operationId, updatedAt: state.record.updated_at, replayed: false,
            bookingStatus: state.record.status, usages: [{ used: payload.items[0].used, discarded: payload.items[0].discarded }] } } })
    })

    return state
}

async function prepareInspection(page, { good = '1', damaged = '1' } = {}) {
    await expect(page.getByLabel('Good quantity for Beaker 250 mL', { exact: true })).toHaveValue('0')
    await expect(page.getByLabel('Damaged quantity for Beaker 250 mL', { exact: true })).toHaveValue('0')

    await page.getByLabel('Good quantity for Beaker 250 mL', { exact: true }).fill(good)

    // An undamaged return keeps the default zero without requiring another field entry.
    if (damaged !== '0') await page.getByLabel('Damaged quantity for Beaker 250 mL', { exact: true }).fill(damaged)
    await page.getByLabel('Line notes for Beaker 250 mL', { exact: true }).fill('Verified glass condition and physical count')
    await page.getByRole('button', { name: 'Review return', exact: true }).click()
}

test('staff record physical handovers without student reports, reconcile chemicals separately and view request snapshots', async ({ page }, testInfo) => {
    const state = await mockHistory(page)

    await signInAs(page, 'staff')
    await page.goto('/staff/returns')
    await expect(page.getByRole('button', { name: 'Return reports', exact: true })).toHaveCount(0)
    await prepareInspection(page)

    await page.setViewportSize({ width: 1440, height: 1050 })
    await page.screenshot({ path: testInfo.outputPath('returns-review-desktop.png'), fullPage: true })

    await page.getByRole('button', { name: 'Save inspection', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'inspection saved' })).toBeVisible()
    await expect(page.getByRole('form', { name: 'Equipment inspection' })).toBeVisible()
    expect(state.record.activity.fulfillments[0].qty_outstanding).toBe(100)

    await page.getByLabel('Used amount of Ethanol 95%', { exact: true }).fill('80')
    await page.getByLabel('Discarded amount of Ethanol 95%', { exact: true }).fill('20')
    await page.getByRole('button', { name: 'Review chemical usage', exact: true }).click()
    await page.getByRole('button', { name: 'Save chemical usage', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'chemical usage saved' })).toBeVisible()

    // A later physical delivery creates another staff audit record without student submission.
    await page.getByRole('button', { name: 'Refresh returns', exact: true }).click()
    await prepareInspection(page, { good: '1', damaged: '0' })
    await page.getByRole('button', { name: 'Save inspection', exact: true }).click()
    await expect(page.getByText('Returned', { exact: true })).toBeVisible()

    await page.getByRole('link', { name: 'View booking record', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Booking and return record', exact: true })).toBeVisible()
    await expect(page.getByRole('table')).toContainText('2 pcs')
    await expect(page.getByRole('table')).toContainText('80 mL used')

    await page.screenshot({ path: testInfo.outputPath('records-detail-desktop.png'), fullPage: true })
    await page.getByRole('link', { name: 'View checkout snapshot', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Historical booking snapshot', exact: true })).toBeVisible()
    await expect(page.getByRole('table')).toContainText('3 pcs')
    await expect(page.getByText('Not yet reconciled', { exact: true })).toBeVisible()

    await page.getByRole('link', { name: 'View current record', exact: true }).click()
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('records-detail-mobile.png'), fullPage: true })
})

test('a committed inspection with a lost response survives reload and an expired session and replays its exact payload once', async ({ page }) => {
    const state = await mockHistory(page, world(), async (route, payload, receipt, saved) => {
        if (saved.attempts.length === 1) { receipt(); return route.abort('connectionreset') }

        if (saved.attempts.length === 2) return route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } })

        return route.fulfill({ json: { ok: true, result: receipt() } })
    })

    await signInAs(page, 'staff')
    await page.goto('/staff/returns')
    await prepareInspection(page)
    await page.getByRole('button', { name: 'Save inspection', exact: true }).evaluate((button) => { button.click(); button.click() })
    await expect(page.getByRole('alert')).toContainText('may already be saved')
    expect(state.attempts).toHaveLength(1)

    await page.reload()
    const recovery = page.getByRole('region', { name: 'Unconfirmed return operations' })
    await recovery.getByRole('button', { name: 'Check saved operation', exact: true }).click()
    await recovery.getByRole('button', { name: 'Sign in again', exact: true }).click()
    await expect(page).toHaveURL(/\/login$/)
    await page.getByLabel('Email', { exact: true }).fill('staff@up.edu.ph')
    await page.getByLabel('Password', { exact: true }).fill('test-password')
    await page.getByRole('button', { name: 'Log in', exact: true }).click()
    await page.goto('/staff/returns')
    await recovery.getByRole('button', { name: 'Check saved operation', exact: true }).click()
    await expect(recovery).toHaveCount(0)

    expect(state.attempts).toHaveLength(3)
    expect(state.attempts[1]).toEqual(state.attempts[0])
    expect(state.attempts[2]).toEqual(state.attempts[0])
    expect(state.record.activity.fulfillments[0].qty_outstanding).toBe(100)
})

test('storage failure prevents sending an inspection and stale reports require deliberate refresh', async ({ page }) => {
    const state = await mockHistory(page, world(), async (route) => route.fulfill({ status: 409, json: { error: { code: 'LIFECYCLE_STALE', message: 'This record changed. Refresh and review.' } } }))

    await page.addInitScript(() => {
        const original = Storage.prototype.setItem

        Storage.prototype.setItem = function (key, value) {
            if (window.__failReturnStorage && key.startsWith('les-return-operation:')) throw new DOMException('Storage full', 'QuotaExceededError')

            return original.call(this, key, value)
        }
        window.__failReturnStorage = true
    })
    await signInAs(page, 'staff')
    await page.goto('/staff/returns')
    await prepareInspection(page)
    await page.getByRole('button', { name: 'Save inspection', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Change was not sent')
    expect(state.attempts).toHaveLength(0)

    await page.evaluate(() => { window.__failReturnStorage = false })
    await page.getByRole('button', { name: 'Save inspection', exact: true }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'Refresh returns and review' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save inspection', exact: true })).toBeDisabled()
    await expect(page.getByRole('region', { name: 'Unconfirmed return operations' })).toHaveCount(0)
})

test('records use one row per request and preserve the design filters, while switching accounts hides staff data', async ({ page }, testInfo) => {
    await mockHistory(page)
    await signInAs(page, 'staff')
    await page.goto('/staff/records')

    await expect(page.getByRole('heading', { name: 'Staff records', exact: true })).toBeVisible()
    await expect(page.getByRole('table').getByRole('row')).toHaveCount(2)
    await expect(page.getByRole('table')).toContainText('3 pcs Beaker 250 mL')
    await expect(page.getByRole('table')).toContainText('100 mL Ethanol 95%')

    const searched = page.waitForRequest((request) => request.url().includes('/admin/records?') && new URL(request.url()).searchParams.get('search') === 'Alex')
    await page.getByLabel('Find a record', { exact: true }).fill('Alex')
    await searched
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.screenshot({ path: testInfo.outputPath('staff-records-list.png'), fullPage: true })

    await page.evaluate(() => window.__setTestIdentity('other-student'))
    await expect(page.getByRole('heading', { name: 'Staff records', exact: true })).toHaveCount(0)
    await expect(page.getByText('alex@example.invalid')).toHaveCount(0)
})

test('a chemical-only borrowed booking can be reconciled without inventing an equipment return', async ({ page }) => {
    const state = world()
    state.reports = []
    state.record.items = state.record.items.filter((item) => item.item_type === 'chemical')
    state.record.activity.fulfillments = state.record.activity.fulfillments.filter((line) => line.request_item_id === chemicalId)
    state.record.status = 'claimed'

    await mockHistory(page, state)
    await signInAs(page, 'staff')
    await page.goto(`/staff/returns?request=${requestId}`)
    await expect(page.getByLabel('Used amount of Ethanol 95%', { exact: true })).toHaveValue('0')
    await expect(page.getByLabel('Discarded amount of Ethanol 95%', { exact: true })).toHaveValue('0')
    await page.getByLabel('Used amount of Ethanol 95%', { exact: true }).fill('80')
    await page.getByLabel('Discarded amount of Ethanol 95%', { exact: true }).fill('20')
    await page.getByRole('button', { name: 'Review chemical usage', exact: true }).click()
    await page.getByRole('button', { name: 'Save chemical usage', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'chemical usage saved' })).toBeVisible()
    expect(state.attempts).toHaveLength(0)
})

async function mockInvestigations(page, state, { lostResponse = false, stale = false } = {}) {
    state.incidents = []

    state.missingAttempts = []

    const receipts = new Map()

    await page.route(`**/api/admin/bookings/${requestId}/missing**`, async (route) => {
        if (route.request().method() === 'GET') {
            const query = new URL(route.request().url()).searchParams

            return route.fulfill({ json: { requestId, reference: state.record.request_no,
                updatedAt: stale ? '2026-12-04T09:00:00.123456Z' : state.record.updated_at,
                at: query.get('at'), page: 1, limit: 20, total: state.incidents.length,
                balances: [{ requestItemId: equipmentId, unresolved: state.incidents.reduce((sum, line) => sum + line.unresolved, 0) }],
                incidents: state.incidents } })
        }

        const payload = route.request().postDataJSON()

        state.missingAttempts.push(payload)

        if (receipts.has(payload.operationId)) return route.fulfill({ json: { ok: true, result: { ...receipts.get(payload.operationId), replayed: true } } })

        const incident = { id: reportId, requestItemId: equipmentId, name: 'Beaker 250 mL', unit: 'pcs', flagged: payload.items[0].quantity,
            found: 0, loss: 0, unresolved: payload.items[0].quantity, actor: 'Lab staff', createdAt: state.record.updated_at,
            notes: payload.items[0].notes, resolutionCount: 0, resolutions: [] }

        state.incidents.push(incident)

        state.record.updated_at = '2026-12-04T04:00:00.123456Z'

        const result = { requestId, operationId: payload.operationId, updatedAt: state.record.updated_at, bookingStatus: 'claimed', replayed: false,
            incidents: [{ incidentId: reportId, unresolvedQuantity: incident.unresolved }] }

        receipts.set(payload.operationId, result)

        if (lostResponse) return route.abort('connectionreset')

        return route.fulfill({ json: { ok: true, result } })
    })

    await page.route(`**/api/admin/bookings/${requestId}/loss`, (route) => {
        const payload = route.request().postDataJSON()

        const incident = state.incidents.find((line) => line.id === payload.items[0].missingIncidentId)

        incident.loss += payload.items[0].quantity

        incident.unresolved -= payload.items[0].quantity

        incident.resolutions.push({ id: secondReportId, outcome: 'loss', quantity: payload.items[0].quantity,
            actor: 'Lab staff', createdAt: '2026-12-04T05:00:00Z', reason: payload.reason })

        incident.resolutionCount += 1

        state.record.activity.fulfillments[0].qty_outstanding -= payload.items[0].quantity

        state.record.activity.fulfillments[0].qty_loss_resolved += payload.items[0].quantity

        state.record.updated_at = '2026-12-04T05:00:00.123456Z'

        return route.fulfill({ json: { ok: true, result: { requestId, operationId: payload.operationId,
            updatedAt: state.record.updated_at, bookingStatus: 'claimed', replayed: false,
            incidents: [{ incidentId: incident.id, unresolvedQuantity: incident.unresolved }] } } })
    })
}

test('investigation survives a lost response and reload, then admin loss appears in both staff and owner history', async ({ page }, testInfo) => {
    const state = await mockHistory(page)

    await mockInvestigations(page, state, { lostResponse: true })

    await signInAs(page, 'staff')

    await page.goto('/staff/returns')

    const investigation = page.getByRole('region', { name: 'Missing-equipment investigation' })

    await investigation.getByLabel('Missing quantity for Beaker 250 mL', { exact: true }).fill('1')

    await investigation.getByLabel('Investigation notes for Beaker 250 mL', { exact: true }).fill('Not located in the laboratory')

    await investigation.getByRole('button', { name: 'Review missing flag', exact: true }).click()

    await investigation.getByRole('button', { name: 'Save missing flag', exact: true }).click()

    await expect(page.getByRole('alert')).toContainText('may already be saved')

    await page.reload()

    await page.getByRole('button', { name: 'Check saved operation', exact: true }).click()

    await expect(page.getByRole('region', { name: 'Unconfirmed return operations' })).toHaveCount(0)

    expect(state.missingAttempts).toHaveLength(2)

    expect(state.missingAttempts[1]).toEqual(state.missingAttempts[0])

    expect(state.record.activity.fulfillments[0].qty_outstanding).toBe(300)

    await investigation.getByLabel(`Loss quantity for incident ${reportId}`, { exact: true }).fill('1')

    await investigation.getByLabel('Reason for loss resolution', { exact: true }).fill('Confirmed unrecoverable after investigation')

    await investigation.getByRole('button', { name: 'Review loss resolution', exact: true }).click()

    await expect(investigation).toContainText('It does not add available stock')

    await investigation.getByRole('button', { name: 'Confirm loss resolution', exact: true }).click()

    await expect(investigation).toContainText('1 pc resolved as loss')

    expect(state.record.activity.fulfillments[0].qty_outstanding).toBe(200)

    await page.setViewportSize({ width: 1440, height: 1000 })

    await page.screenshot({ path: testInfo.outputPath('investigation-desktop.png'), fullPage: true })

    await page.goto(`/staff/records/${requestId}`)

    await expect(investigation).toContainText('Confirmed unrecoverable after investigation')

    // The student's read route exposes history but no flag or loss controls.
    await page.route(`**/api/bookings/${requestId}/activity`, (route) => route.fulfill({ json: { request: state.record } }))

    await page.route(`**/api/bookings/${requestId}/missing?*`, (route) => route.fulfill({ json: {
        requestId, reference: state.record.request_no, updatedAt: state.record.updated_at,
        at: null, page: 1, limit: 20, total: 1, balances: [{ requestItemId: equipmentId, unresolved: 0 }], incidents: state.incidents,
    } }))

    await page.evaluate(() => window.__setTestIdentity('student'))

    await page.goto(`/student/requests/${requestId}`)

    await expect(investigation).toContainText('1 pc resolved as loss')

    await expect(investigation.getByRole('button', { name: /Review missing|Review loss/ })).toHaveCount(0)

    await page.setViewportSize({ width: 390, height: 844 })

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

    await page.screenshot({ path: testInfo.outputPath('investigation-owner-mobile.png'), fullPage: true })
})

test('lab aides can investigate but never receive loss controls, and mismatching versions block investigation saves', async ({ page }) => {
    const state = await mockHistory(page)

    await mockInvestigations(page, state, { stale: true })

    state.incidents.push({ id: reportId, requestItemId: equipmentId, name: 'Beaker 250 mL', unit: 'pcs', flagged: 100,
        found: 0, loss: 0, unresolved: 100, actor: 'Lab staff', createdAt: state.record.updated_at,
        notes: 'Investigation pending', resolutionCount: 0, resolutions: [] })

    await signInAs(page, 'lab-aid')

    await page.goto('/staff/returns')

    const investigation = page.getByRole('region', { name: 'Missing-equipment investigation' })

    await expect(investigation).toContainText('This booking changed')

    await expect(investigation.getByRole('button', { name: 'Review missing flag', exact: true })).toBeDisabled()

    await expect(investigation.getByRole('heading', { name: 'Administrator loss resolution', exact: true })).toHaveCount(0)

    expect(state.missingAttempts).toHaveLength(0)
})
