import { test, expect, signInAs, mockInventory } from './fixtures.js'

async function fillBooking(page, date) {
    await page.getByRole('button', { name: 'Add item', exact: true }).click()
    await page.getByRole('button', { name: 'Add Test beaker', exact: true }).click()
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByLabel('Subject', { exact: true }).fill('Chem 16')
    await page.getByLabel('Purpose', { exact: true }).selectOption('Research')
    await page.getByLabel('Borrowing date', { exact: true }).fill(date)
    await page.getByLabel('Return date', { exact: true }).fill(date)
}

test.describe('booking from Honolulu', () => {
    test.use({ timezoneId: 'Pacific/Honolulu' })

    test('rejects a date that has already ended in Manila', async ({ page }) => {
        await page.clock.setFixedTime(new Date('2026-11-30T16:30:00Z'))
        await mockInventory(page)

        let submissions = 0
        await page.route('**/api/bookings', async (route) => {
            submissions += 1
            await route.fulfill({ json: { reference: 'REQ-TZ', status: 'Pending' } })
        })

        await signInAs(page)
        await page.goto('/student/booking')
        await expect(page.getByLabel('Borrowing date', { exact: true })).toHaveAttribute('min', '2026-12-01')
        await expect(page.getByLabel('Return date', { exact: true })).toHaveAttribute('min', '2026-12-01')

        await fillBooking(page, '2026-11-30')
        await page.getByRole('button', { name: 'Submit request', exact: true }).click()

        await expect(page.getByRole('alert')).toContainText('Borrowing date cannot be in the past.')
        expect(submissions).toBe(0)
    })
})

test.describe('booking from Tokyo', () => {
    test.use({ timezoneId: 'Asia/Tokyo' })

    test('accepts the current Manila date and submits it unchanged', async ({ page }) => {
        await page.clock.setFixedTime(new Date('2026-11-30T15:30:00Z'))
        await mockInventory(page)

        const submissions = []
        await page.route('**/api/bookings', async (route) => {
            submissions.push(route.request().postDataJSON())
            await route.fulfill({ json: { reference: 'REQ-TZ', status: 'Pending' } })
        })

        await signInAs(page)
        await page.goto('/student/booking')
        await expect(page.getByLabel('Borrowing date', { exact: true })).toHaveAttribute('min', '2026-11-30')

        await fillBooking(page, '2026-11-30')
        await page.getByRole('button', { name: 'Submit request', exact: true }).click()

        await expect(page.getByRole('status').filter({ hasText: 'REQ-TZ' })).toBeVisible()
        expect(submissions).toHaveLength(1)
        expect(submissions[0]).toMatchObject({ borrowDate: '2026-11-30', returnDate: '2026-11-30' })
    })
})
