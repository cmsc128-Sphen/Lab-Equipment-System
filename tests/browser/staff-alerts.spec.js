import { test, expect, signInAs } from './fixtures.js'

const requestId = '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc'
const alertLink = `/inventory/admin?request=${requestId}`

async function mockQueue(page) {
    // The linked request is deliberately absent from this queue page.
    await page.route('**/api/admin/bookings?*', (route) => route.fulfill({
        json: { bookings: [], total: 0, page: 1, limit: 20, truncated: false },
    }))
}

test('staff email links survive login and load a request outside the current queue page', async ({ page }) => {
    await mockQueue(page)

    await page.route(`**/api/admin/bookings/${requestId}`, (route) => route.fulfill({ json: { booking: {
        id: requestId, request_no: 'REQ-STAFF-ALERT',
        created_at: '2026-11-30T00:00:00Z', updated_at: '2026-11-30T00:00:00Z',
        requester_snapshot: { name: 'Test Student', id_number: 'TEST-1', email: 'test@up.edu.ph', requester_type: 'undergraduate' },
        subject: 'Chem 16', purpose: 'Research', borrow_date: '2026-12-01', return_date: '2026-12-02', status: 'pending',
        lines: [{ id: 'line', item_name: 'Test beaker', unit: 'pcs', quantity_scale: 100, qty_requested: 300,
            qty_approved: 0, item: { available: 600, is_active: true, category: { name: 'Glassware', is_active: true } } }],
    } } }))

    await page.goto(alertLink)

    await page.getByLabel('Email', { exact: true }).fill('staff@up.edu.ph')

    await page.getByLabel('Password', { exact: true }).fill('test-password')

    await page.getByRole('button', { name: 'Log in', exact: true }).click()

    await expect(page).toHaveURL(new RegExp(`request=${requestId}$`))

    await expect(page.getByRole('heading', { name: 'Request REQ-STAFF-ALERT', exact: true })).toBeVisible()

    await expect(page.getByRole('button', { name: /Approve request/ })).toBeEnabled()

    await page.reload()

    await expect(page.getByRole('heading', { name: 'Request REQ-STAFF-ALERT', exact: true })).toBeVisible()
})

test('students following a staff alert cannot load the staff booking API', async ({ page }) => {
    const requests = []

    page.on('request', (request) => {
        if (request.url().includes('/api/admin/bookings')) requests.push(request.url())
    })

    await signInAs(page)

    await page.goto(alertLink)

    await expect(page).toHaveURL(/\/student\/home$/)

    expect(requests).toEqual([])
})

test('a missing linked request shows an error without falling back to another booking', async ({ page }) => {
    await mockQueue(page)

    await page.route(`**/api/admin/bookings/${requestId}`, (route) => route.fulfill({
        status: 404, json: { error: { message: 'Booking not found.' } },
    }))

    await signInAs(page, 'staff')

    await page.goto(alertLink)

    await expect(page.getByRole('alert').filter({ hasText: 'Booking not found.' })).toBeVisible()

    await expect(page.getByRole('button', { name: /Approve request/ })).toHaveCount(0)
})
