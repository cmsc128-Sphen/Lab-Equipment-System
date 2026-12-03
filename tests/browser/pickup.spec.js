import { test, expect, signInAs } from './fixtures.js'

const requestId = '11111111-1111-4111-8111-111111111111'

const approvedLine = '22222222-2222-4222-8222-222222222222'

const unapprovedLine = '33333333-3333-4333-8333-333333333333'

async function mockPickup(page, handlePickup) {
    const booking = {
        id: requestId, request_no: 'REQ-PICKUP-TEST', status: 'ready',
        updated_at: '2026-12-03T00:00:00.123456+00:00', created_at: '2026-12-03T00:00:00Z',
        borrow_date: '2026-12-03', return_date: '2026-12-04', subject: 'Chem 16', purpose: 'Research',
        requester_snapshot: { name: 'Test Student', id_number: 'TEST-1', email: 'test@up.edu.ph', requester_type: 'undergraduate' },
        lines: [
            { id: approvedLine, item_name: 'Allocated beaker', unit: 'pcs', quantity_scale: 100, qty_requested: 200, qty_approved: 200,
                item: { available: 300, is_active: true, category: { name: 'Glassware', is_active: true } } },
            { id: unapprovedLine, item_name: 'Unavailable tube', unit: 'pcs', quantity_scale: 100, qty_requested: 100, qty_approved: 0,
                item: { available: 0, is_active: true, category: { name: 'Glassware', is_active: true } } },
        ],
    }

    const attempts = []

    await page.route('**/api/admin/bookings?*', (route) => route.fulfill({ json: {
        bookings: [booking], total: 1, page: 1, limit: 20, truncated: false,
    } }))

    await page.route('**/api/admin/bookings/*', (route) => route.fulfill({ json: { booking } }))

    await page.route('**/api/admin/bookings/*/pickup', async (route) => {
        const payload = route.request().postDataJSON()

        attempts.push(payload)

        await handlePickup(route, payload, booking, attempts.length)
    })

    return attempts
}

function receipt(payload) {
    return { ok: true, result: {
        requestId, reference: 'REQ-PICKUP-TEST', operationId: payload.operationId,
        status: 'claimed', updatedAt: '2026-12-03T00:01:00Z', replayed: true,
    } }
}

test('pickup sends only approved lines and a rapid double click cannot issue twice', async ({ page }) => {
    const attempts = await mockPickup(page, async (route, payload, booking) => {
        booking.status = 'claimed'

        booking.updated_at = '2026-12-03T00:01:00Z'

        await route.fulfill({ json: receipt(payload) })
    })

    await signInAs(page, 'staff')

    await page.goto('/inventory/admin')

    const confirm = page.getByRole('button', { name: 'Confirm physical pickup', exact: true })

    await expect(confirm).toBeEnabled()

    // Dispatch both clicks in one browser task, before a React rerender can disable the button.
    await confirm.evaluate((button) => { button.click(); button.click() })

    await expect(page.getByRole('status').filter({ hasText: 'pickup saved as Claimed' })).toBeVisible()

    expect(attempts).toHaveLength(1)

    expect(attempts[0].items).toEqual([{ requestItemId: approvedLine, quantity: 200 }])

    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('les-pickup-attempt:')))).toEqual([])
})

test('a committed pickup with a lost response survives reload and an expired-session retry', async ({ page }) => {
    const attempts = await mockPickup(page, async (route, payload, booking, count) => {
        if (count === 1) {
            booking.status = 'claimed'

            booking.updated_at = '2026-12-03T00:01:00Z'

            await route.abort('connectionreset')
        } else if (count === 2) {
            await route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } })
        } else {
            await route.fulfill({ json: receipt(payload) })
        }
    })

    await signInAs(page, 'staff')

    await page.goto('/inventory/admin')

    await page.getByLabel('Actual issued quantity of Allocated beaker', { exact: true }).fill('1')

    await page.getByRole('textbox', { name: 'Pickup reduction reason (required)', exact: true }).fill('Only one collected')

    await page.getByRole('button', { name: 'Confirm physical pickup', exact: true }).click()

    await expect(page.getByRole('alert')).toContainText('Pickup may already be saved')

    await expect(page.getByLabel('Actual issued quantity of Allocated beaker', { exact: true })).toBeDisabled()

    await page.reload()

    // The booking is now Claimed; recovery must remain available outside the Ready-only form.
    const recovery = page.getByRole('region', { name: 'Unconfirmed pickups', exact: true })

    await recovery.getByRole('button', { name: 'Check pickup status', exact: true }).click()

    await expect(recovery.getByRole('button', { name: 'Sign in again', exact: true })).toBeVisible()

    await recovery.getByRole('button', { name: 'Sign in again', exact: true }).click()

    await expect(page).toHaveURL(/\/login$/)

    await page.getByLabel('Email', { exact: true }).fill('staff@up.edu.ph')

    await page.getByLabel('Password', { exact: true }).fill('test-password')

    await page.getByRole('button', { name: 'Log in', exact: true }).click()

    await recovery.getByRole('button', { name: 'Check pickup status', exact: true }).click()

    await expect(recovery).toHaveCount(0)

    expect(attempts).toHaveLength(3)

    expect(attempts[1]).toEqual(attempts[0])

    expect(attempts[2]).toEqual(attempts[0])

    expect(attempts[0].expectedUpdatedAt).toBe('2026-12-03T00:00:00.123456+00:00')

    expect(attempts[0].items).toEqual([{ requestItemId: approvedLine, quantity: 100 }])
})

test('pickup is not sent if browser storage cannot save its recovery copy', async ({ page }) => {
    const attempts = await mockPickup(page, async (route, payload) => route.fulfill({ json: receipt(payload) }))

    await page.addInitScript(() => {
        const setItem = Storage.prototype.setItem

        Storage.prototype.setItem = function (key, value) {
            if (key.startsWith('les-pickup-attempt:')) throw new DOMException('Storage quota exceeded', 'QuotaExceededError')

            return setItem.call(this, key, value)
        }
    })

    await signInAs(page, 'staff')

    await page.goto('/inventory/admin')

    await page.getByRole('button', { name: 'Confirm physical pickup', exact: true }).click()

    await expect(page.getByRole('alert')).toContainText('could not save a recovery copy')

    expect(attempts).toHaveLength(0)
})

test('switching accounts hides the previous account pickup check and restores it only for its owner', async ({ page }) => {
    await mockPickup(page, async (route) => route.abort('connectionreset'))

    await signInAs(page, 'staff')

    await page.goto('/inventory/admin')

    await page.getByRole('button', { name: 'Confirm physical pickup', exact: true }).click()

    const recovery = page.getByRole('region', { name: 'Unconfirmed pickups', exact: true })

    await expect(recovery).toBeVisible()

    await page.evaluate(() => window.__setTestIdentity('other-student'))

    await expect(recovery).toHaveCount(0)

    await page.evaluate(() => window.__setTestIdentity('staff'))

    await expect(recovery).toBeVisible()
})
