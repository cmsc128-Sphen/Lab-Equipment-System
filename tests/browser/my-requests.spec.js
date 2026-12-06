import { test, expect, signInAs } from './fixtures.js'

const bookingId = '22222222-2222-4222-8222-222222222222'

const equipmentId = '33333333-3333-4333-8333-333333333333'

const chemicalId = '44444444-4444-4444-8444-444444444444'

function booking() {
    return {
        id: bookingId, request_no: 'REQ-MY-REQUESTS', subject: 'Chem 16', purpose: 'Research',
        borrow_date: '2026-12-03', return_date: '2099-12-04', created_at: '2026-12-01T01:00:00Z',
        updated_at: '2026-12-04T06:00:00.123456Z', status: 'claimed',
        items: [
            { id: equipmentId, item_name: 'Beaker 250 mL', item_type: 'equipment', unit: 'pcs', quantity_scale: 100, qty_requested: 300, qty_approved: 300 },
            { id: chemicalId, item_name: 'Ethanol 95%', item_type: 'chemical', unit: 'mL', quantity_scale: 100, qty_requested: 10000, qty_approved: 10000 },
        ],
        activity: {
            fulfillments: [
                { request_item_id: equipmentId, is_returnable: true, qty_issued: 300, qty_returned_good: 100,
                    qty_returned_damaged: 100, qty_loss_resolved: 0, qty_outstanding: 100, issued_at: '2026-12-03T01:00:00Z' },
                { request_item_id: chemicalId, is_returnable: false, qty_issued: 10000, qty_returned_good: 0,
                    qty_returned_damaged: 0, qty_loss_resolved: 0, qty_outstanding: 0, issued_at: '2026-12-03T01:00:00Z' },
            ],
            chemicalUsages: [{ request_item_id: chemicalId, revision: { used: 8000, discarded: 2000 } }],
            inspections: [{ id: 'inspection', created_at: '2026-12-04T06:00:00Z', notes: 'One beaker cracked; another remains outstanding.',
                return_request: { return_no: 'RET-1' }, items: [{ return_item_id: 'return-line', unit: 'pcs', qty_good: 100, qty_damaged: 100, qty_not_received: 0, notes: 'Cracked glass' }] }],
            latestInspectionAt: '2026-12-04T06:00:00Z', latestReturnAt: '2026-12-04T06:00:00Z', historyTruncated: false,
        },
    }
}

async function mockActivity(page, saved = booking()) {
    await page.route(`**/api/bookings/${bookingId}/missing?*`, (route) => route.fulfill({ json: {
        requestId: bookingId, reference: saved.request_no, updatedAt: saved.updated_at,
        at: null, page: 1, limit: 20, total: 0, balances: [], incidents: [],
    } }))

    await page.route('**/api/bookings/activity?*', (route) => {
        const url = new URL(route.request().url())

        return route.fulfill({ json: { requests: [saved], total: 1, page: Number(url.searchParams.get('page')), limit: 4 } })
    })

    await page.route(`**/api/bookings/${bookingId}/activity`, (route) => route.fulfill({ json: { request: saved } }))
}

test('My requests groups items under one request and opens the real cumulative return details', async ({ page }, testInfo) => {
    await mockActivity(page)

    await signInAs(page)

    await page.goto('/student/requests')

    const table = page.getByRole('table')

    // Equipment and chemical quantities belong to the same request row.
    await expect(table.getByRole('row')).toHaveCount(2)
    await expect(table).toContainText('3 pcs Beaker 250 mL')
    await expect(table).toContainText('100 mL Ethanol 95%')
    await expect(table).toContainText('Partially returned')
    await expect(page.getByRole('button', { name: /Export/ })).toHaveCount(0)

    await page.setViewportSize({ width: 1440, height: 1000 })

    await page.screenshot({ path: testInfo.outputPath('my-requests-desktop.png'), fullPage: true })

    await page.getByRole('link', { name: 'View details for REQ-MY-REQUESTS' }).click()

    await expect(page.getByRole('heading', { name: 'Borrowing and return details' })).toBeVisible()
    await expect(page.getByRole('table')).toContainText('80 mL used')
    await expect(page.getByRole('table')).toContainText('20 mL discarded')
    await expect(page.getByRole('table')).toContainText('1 pc')
    await expect(page.getByRole('region', { name: 'Inspection history' })).toContainText('RET-1')

    await page.screenshot({ path: testInfo.outputPath('request-detail-desktop.png'), fullPage: true })

    await page.setViewportSize({ width: 390, height: 844 })

    await expect(page.getByRole('button', { name: 'Refresh request', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

    await page.screenshot({ path: testInfo.outputPath('request-detail-mobile.png'), fullPage: true })
})

test('pending filters and item-name searches are sent to the request-based API and read errors remain retryable', async ({ page }) => {
    await mockActivity(page)

    await signInAs(page)

    await page.goto('/student/requests')

    const response = page.waitForRequest((request) => request.url().includes('/bookings/activity?') && new URL(request.url()).searchParams.get('search') === 'Beaker')

    await page.getByLabel('Find a record', { exact: true }).fill('Beaker')
    await response

    await page.route('**/api/bookings/activity?*', (route) => route.fulfill({ status: 503, json: { error: { message: 'Unable to load your requests. Try again.' } } }))
    await page.getByLabel('Status', { exact: true }).selectOption('pending')

    await expect(page.getByRole('alert')).toContainText('Unable to load')
    await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'View details for REQ-MY-REQUESTS' })).toHaveCount(0)
})

test('a closed loss is not displayed as fully returned and an unverified return remains overdue', async ({ page }) => {
    const saved = booking()

    saved.status = 'closed'
    saved.activity.fulfillments[0].qty_loss_resolved = 100
    saved.activity.fulfillments[0].qty_outstanding = 0

    await mockActivity(page, saved)
    await signInAs(page)
    await page.goto(`/student/requests/${bookingId}`)

    await expect(page.getByText('Completed', { exact: true })).toBeVisible()
    await expect(page.getByRole('table')).toContainText('Resolved with loss')

    saved.status = 'return_pending'
    saved.return_date = '2020-01-01'
    saved.activity.fulfillments[0].qty_loss_resolved = 0
    saved.activity.fulfillments[0].qty_outstanding = 100

    await mockActivity(page, saved)
    await page.reload()

    await expect(page.getByText('Overdue', { exact: true })).toBeVisible()
    await expect(page.getByRole('status')).toContainText('Staff inspection is pending')
})

test('switching accounts drops loaded request rows and reloads the new owner scope', async ({ page }) => {
    await mockActivity(page)
    await signInAs(page)
    await page.goto('/student/requests')

    await expect(page.getByRole('link', { name: 'View details for REQ-MY-REQUESTS' })).toBeVisible()

    await page.route('**/api/bookings/activity?*', (route) => route.fulfill({ json: { requests: [], total: 0, page: 1, limit: 4 } }))
    await page.evaluate(() => window.__setTestIdentity('other-student'))

    await expect(page.getByRole('link', { name: 'View details for REQ-MY-REQUESTS' })).toHaveCount(0)
    await expect(page.getByText('No requests match these filters.', { exact: true })).toBeVisible()
})
