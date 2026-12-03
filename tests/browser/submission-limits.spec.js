import { test, expect, signInAs, mockInventory } from './fixtures.js'

async function fillBooking(page) {
    await page.goto('/student/booking')

    await page.getByRole('button', { name: 'Add item', exact: true }).click()

    await page.getByRole('button', { name: 'Add Test beaker', exact: true }).click()

    await page.getByRole('button', { name: 'Close', exact: true }).click()

    await page.getByLabel('Subject', { exact: true }).fill('Chem 16')

    await page.getByLabel('Purpose', { exact: true }).selectOption('Research')

    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10)

    await page.getByLabel('Borrowing date', { exact: true }).fill(tomorrow)

    await page.getByLabel('Return date', { exact: true }).fill(tomorrow)
}

test('a quota rejection shows a wait message and preserves the draft/key through reload', async ({ page }) => {
    await mockInventory(page)

    const attempts = []

    await page.route('**/api/bookings', async (route) => {
        attempts.push(route.request().postDataJSON())

        if (attempts.length === 1) {
            await route.fulfill({ status: 429, headers: { 'Retry-After': '600' }, json: { error: {
                code: 'SUBMISSION_RATE_LIMITED', message: 'Try again in 10 minutes. Your entries are kept.',
                retryAfterSeconds: 600, resetAt: '2026-12-03T00:10:00Z', kind: 'booking',
            } } })
        } else {
            await route.fulfill({ status: 201, json: { reference: 'REQ-AFTER-WAIT', status: 'Pending' } })
        }
    })

    await signInAs(page)

    await fillBooking(page)

    await page.getByRole('button', { name: 'Submit request', exact: true }).click()

    await expect(page.getByRole('alert')).toContainText('Try again in 10 minutes')

    await expect(page.getByLabel('Subject', { exact: true })).toBeEnabled()

    // The server authoritatively rejected this new save; retain its form and key rather than an unknown-outcome lock.
    await page.reload()

    await expect(page.getByLabel('Subject', { exact: true })).toHaveValue('Chem 16')

    await expect(page.getByRole('button', { name: 'Edit Test beaker', exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Submit request', exact: true }).click()

    await expect(page.getByRole('status').filter({ hasText: 'REQ-AFTER-WAIT' })).toBeVisible()

    expect(attempts).toHaveLength(2)

    expect(attempts[1]).toEqual(attempts[0])
})

test('a rationing rejection leaves quantities editable and saves only the corrected attempt', async ({ page }) => {
    await mockInventory(page)

    const attempts = []

    await page.route('**/api/bookings', async (route) => {
        attempts.push(route.request().postDataJSON())

        if (attempts.length === 1) {
            await route.fulfill({ status: 409, json: { error: {
                code: 'RATION_LIMIT_EXCEEDED', message: 'This item is limited to 2 pcs per request.',
            } } })
        } else {
            await route.fulfill({ status: 201, json: { reference: 'REQ-CAPPED', status: 'Pending' } })
        }
    })

    await signInAs(page)

    await fillBooking(page)

    await page.getByRole('button', { name: 'Edit Test beaker', exact: true }).click()

    await page.getByLabel('Quantity (pcs)', { exact: true }).fill('3')

    await page.getByRole('button', { name: 'Submit request', exact: true }).click()

    await expect(page.getByRole('alert')).toContainText('limited to 2 pcs')

    await expect(page.getByLabel('Quantity (pcs)', { exact: true })).toBeEnabled()

    await page.getByLabel('Quantity (pcs)', { exact: true }).fill('2')

    await page.getByRole('button', { name: 'Submit request', exact: true }).click()

    await expect(page.getByRole('status').filter({ hasText: 'REQ-CAPPED' })).toBeVisible()

    expect(attempts[1].submissionKey).toBe(attempts[0].submissionKey)

    expect(attempts.map((attempt) => attempt.items[0].quantity)).toEqual([300, 200])
})
