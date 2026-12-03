import { test, expect, signInAs, inventoryItem, mockInventory } from './fixtures.js'

test('stock response loss survives reload and reuses the original operation without adding twice', async ({ page }) => {
    let available = 600

    let version = '2026-11-30T00:00:00Z'

    const attempts = []

    await page.route('**/api/admin/inventory?*', (route) => route.fulfill({ json: {
        items: [inventoryItem({ updatedAt: version,
            stock: { total: available, available, reserved: 0, checkedOut: 0, unusable: 0 } })],
        total: 1, page: 1, limit: 200, truncated: false,
    } }))

    await page.route('**/api/admin/inventory/*/adjust', async (route) => {
        const payload = route.request().postDataJSON()

        attempts.push(payload)

        if (attempts.length === 1) {
            // Simulate a successful write whose response never reached the browser.
            available += payload.quantity

            version = '2026-11-30T00:01:00Z'

            await route.abort('connectionreset')

            return
        }

        await route.fulfill({ json: { ok: true, result: {
            itemId: inventoryItem().id, updatedAt: version, replayed: true,
            stock: { available, total: available, reserved: 0, checked_out: 0, unusable: 0 },
        } } })
    })

    await signInAs(page, 'staff')

    await page.goto('/inventory/admin/items')

    await page.getByRole('button', { name: 'Adjust stock', exact: true }).click()

    await page.getByRole('spinbutton').fill('2')

    await page.getByRole('textbox', { name: /Reason/ }).fill('New stock received')

    await page.getByRole('button', { name: 'Review change', exact: true }).click()

    await page.getByRole('button', { name: 'Confirm change', exact: true }).click()

    await expect(page.getByText(/This change may already be saved/)).toBeVisible()

    await page.reload()

    await page.getByRole('button', { name: 'Adjust stock', exact: true }).click()

    await expect(page.getByText(/This change may already be saved/)).toBeVisible()

    await page.getByRole('button', { name: 'Confirm change', exact: true }).click()

    await expect(page.getByRole('dialog')).toHaveCount(0)

    expect(attempts).toHaveLength(2)

    expect(attempts[1]).toEqual(attempts[0])

    expect(available).toBe(800)

    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('les-stock-adjustment:')))).toEqual([])
})

test('receipt links survive login, show readiness, recover expired sessions and hide the previous account', async ({ page }) => {
    const requestId = '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc'

    let status = 'approved'

    let expired = false

    await page.route('**/api/bookings/*/activity', async (route) => {
        const owner = route.request().headers().authorization === 'Bearer student'

        if (!owner || expired) {
            await route.fulfill({ status: expired ? 401 : 404, json: { error: { message: 'Request unavailable' } } })

            return
        }

        await route.fulfill({ json: { request: {
            id: requestId, request_no: 'REQ-RECEIPT', created_at: '2026-11-30T00:00:00Z', updated_at: '2026-11-30T00:00:00Z',
            status, subject: 'Chem 16', purpose: 'Research', borrow_date: '2026-12-01', return_date: '2026-12-02',
            staff_notes: 'Partial allocation', denial_reason: '',
            pickup_instructions: status === 'ready' ? 'Collect from the laboratory desk.' : null,
            items: [{ id: 'line', item_name: 'Test beaker', unit: 'pcs', quantity_scale: 100, qty_requested: 600, qty_approved: 200 }],
        } } })
    })

    await page.goto(`/student/requests/${requestId}`)

    await page.getByLabel('Email', { exact: true }).fill('student@up.edu.ph')

    await page.getByLabel('Password', { exact: true }).fill('test-password')

    await page.getByRole('button', { name: 'Log in', exact: true }).click()

    await expect(page).toHaveURL(new RegExp(`/student/requests/${requestId}$`))

    await expect(page.getByRole('heading', { name: 'Request REQ-RECEIPT', exact: true })).toBeVisible()

    await expect(page.getByText(/Please wait for a ready-for-pickup/)).toBeVisible()

    status = 'ready'

    await page.getByRole('button', { name: 'Refresh request', exact: true }).click()

    await expect(page.getByText('Collect from the laboratory desk.', { exact: true })).toBeVisible()

    expired = true

    await page.getByRole('button', { name: 'Refresh request', exact: true }).click()

    await page.getByRole('button', { name: 'Sign in again', exact: true }).click()

    await expect(page).toHaveURL(/\/login$/)

    expired = false

    await page.getByLabel('Email', { exact: true }).fill('student@up.edu.ph')

    await page.getByLabel('Password', { exact: true }).fill('test-password')

    await page.getByRole('button', { name: 'Log in', exact: true }).click()

    await expect(page.getByRole('heading', { name: 'Request REQ-RECEIPT', exact: true })).toBeVisible()

    // Changing identity must remove the previous student's receipt immediately.
    await page.evaluate(() => window.__setTestIdentity('other-student'))

    await expect(page.getByText('Request not found.', { exact: true })).toBeVisible()

    await expect(page.getByRole('heading', { name: 'Request REQ-RECEIPT', exact: true })).toHaveCount(0)
})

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

test('a booking is not sent when its retry copy cannot be saved in this browser', async ({ page }) => {
    await mockInventory(page)

    const attempts = []

    await page.route('**/api/bookings', async (route) => {
        attempts.push(route.request().postDataJSON())
        await route.fulfill({ json: { reference: 'REQ-UNEXPECTED', status: 'Pending' } })
    })

    await signInAs(page)

    // Fail only booking-draft writes, as a full or blocked storage would.
    await page.addInitScript(() => {
        const setItem = Storage.prototype.setItem
        Storage.prototype.setItem = function (key, value) {
            if (key.startsWith('lab-equipment-booking-draft:')) throw new DOMException('Quota exceeded', 'QuotaExceededError')
            return setItem.call(this, key, value)
        }
    })

    await fillBooking(page)

    await page.getByRole('button', { name: 'Submit request', exact: true }).click()

    await expect(page.getByRole('alert').filter({ hasText: "Your request wasn't sent" })).toBeVisible()

    expect(attempts).toHaveLength(0)

    await expect(page.getByLabel('Subject', { exact: true })).toHaveValue('Chem 16')
})

test('an expired session while checking an unresolved booking offers sign-in from the recovery panel', async ({ page }) => {
    await mockInventory(page)

    const attempts = []

    await page.route('**/api/bookings', async (route) => {
        attempts.push(route.request().postDataJSON())

        if (attempts.length === 1) await route.abort('connectionreset')
        else await route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED', message: 'Sign in again.' } } })
    })

    await signInAs(page)

    await fillBooking(page)

    await page.getByRole('button', { name: 'Submit request', exact: true }).click()

    await page.getByRole('button', { name: 'Check request status', exact: true }).click()

    const recovery = page.getByRole('alert').filter({ hasText: "We couldn't confirm your last request" })

    await expect(recovery.getByRole('button', { name: 'Sign in again', exact: true })).toBeVisible()

    // The unresolved attempt stays locked; it is never replaced by an edited request.
    await expect(page.getByLabel('Subject', { exact: true })).toBeDisabled()

    expect(attempts).toHaveLength(2)

    expect(attempts[1]).toEqual(attempts[0])
})

test('a proxy 502 while the API restarts keeps the draft and the retry confirms the one saved request', async ({ page }) => {
    await mockInventory(page)

    const attempts = []

    await page.route('**/api/bookings', async (route) => {
        expect(route.request().method()).toBe('POST')

        attempts.push(route.request().postDataJSON())

        // The proxy returns an empty body when it cannot reach the API.
        if (attempts.length === 1) await route.fulfill({ status: 502, contentType: 'text/plain', body: '' })
        else await route.fulfill({ json: { reference: 'REQ-RESTART', status: 'Pending' } })
    })

    await signInAs(page)

    await fillBooking(page)

    await page.getByRole('button', { name: 'Submit request', exact: true }).click()

    const recovery = page.getByRole('alert').filter({ hasText: "We couldn't confirm your last request" })

    await expect(recovery).toContainText("The booking service didn't respond. It may be restarting. Your entries are kept. Wait a moment, then select Check request status. Your request won't be saved twice.")

    const subject = page.getByLabel('Subject', { exact: true })

    await expect(subject).toBeDisabled()

    // Reopen without tab storage to verify the saved draft survives.
    await page.evaluate(() => sessionStorage.clear())

    await page.reload()

    await expect(recovery).toBeVisible()

    await expect(subject).toHaveValue('Chem 16')

    await expect(subject).toBeDisabled()

    await page.getByRole('button', { name: 'Check request status', exact: true }).click()

    await expect(page.getByRole('heading', { name: 'Request saved', exact: true })).toBeVisible()

    await expect(page.getByRole('status').filter({ hasText: 'REQ-RESTART' })).toContainText('Pending')

    expect(attempts).toHaveLength(2)

    expect(attempts[1]).toEqual(attempts[0])
})

test('a non-JSON 200 response stays unresolved until the replay confirms it', async ({ page }) => {
    await mockInventory(page)

    const attempts = []

    await page.route('**/api/bookings', async (route) => {
        expect(route.request().method()).toBe('POST')

        attempts.push(route.request().postDataJSON())

        // A successful HTTP status alone cannot confirm a booking.
        if (attempts.length === 1) await route.fulfill({ status: 200, contentType: 'text/html', body: '<html>' })
        else await route.fulfill({ json: { reference: 'REQ-HTML', status: 'Pending' } })
    })

    await signInAs(page)

    await fillBooking(page)

    await page.getByRole('button', { name: 'Submit request', exact: true }).click()

    const recovery = page.getByRole('alert').filter({ hasText: "We couldn't confirm your last request" })

    await expect(recovery).toContainText("We couldn't confirm your request was saved. Select Check request status. It won't be saved twice.")

    await page.getByRole('button', { name: 'Check request status', exact: true }).click()

    await expect(page.getByRole('heading', { name: 'Request saved', exact: true })).toBeVisible()

    await expect(page.getByRole('status').filter({ hasText: 'REQ-HTML' })).toContainText('Pending')

    expect(attempts).toHaveLength(2)

    expect(attempts[1]).toEqual(attempts[0])
})

test('a replay after staff disapproval shows the actual status after reopening', async ({ page }) => {
    await mockInventory(page)

    const attempts = []

    await page.route('**/api/bookings', async (route) => {
        expect(route.request().method()).toBe('POST')

        attempts.push(route.request().postDataJSON())

        // Staff review takes place after the save whose response was lost.
        if (attempts.length === 1) await route.abort('connectionreset')
        else await route.fulfill({ json: { reference: 'REQ-DENIED', status: 'Disapproved', replayed: true } })
    })

    await signInAs(page)

    await fillBooking(page)

    await page.getByRole('button', { name: 'Submit request', exact: true }).click()

    const recovery = page.getByRole('alert').filter({ hasText: "We couldn't confirm your last request" })

    await expect(recovery).toBeVisible()

    await page.evaluate(() => sessionStorage.clear())

    await page.reload()

    await expect(recovery).toBeVisible()

    await page.getByRole('button', { name: 'Check request status', exact: true }).click()

    const status = page.getByRole('status').filter({ hasText: 'REQ-DENIED' })

    await expect(status).toContainText('Disapproved')

    await expect(status).toContainText('Lab staff have already reviewed this request.')

    expect(attempts).toHaveLength(2)

    expect(attempts[1]).toEqual(attempts[0])
})


test('failed recovery sign-out shows feedback, then the same account resumes the original request after login', async ({ page }) => {
    await mockInventory(page)

    const attempts = []

    await page.route('**/api/bookings', async (route) => {
        attempts.push(route.request().postDataJSON())

        if (attempts.length === 1) {
            await route.abort('connectionreset')
        } else if (attempts.length === 2) {
            await route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } })
        } else {
            await route.fulfill({ json: { reference: 'REQ-REAUTH', status: 'Approved' } })
        }
    })

    await signInAs(page)

    await fillBooking(page)

    await page.getByRole('button', { name: 'Submit request', exact: true }).click()

    await page.getByRole('button', { name: 'Check request status', exact: true }).click()

    // The failed sign-out must be visible and leave the retry copy untouched.
    await page.evaluate(() => { window.__testSignOutFailure = true })

    await page.getByRole('button', { name: 'Sign in again', exact: true }).click()

    await expect(page.getByRole('alert').filter({ hasText: 'Unable to sign out.' })).toContainText('Your saved request is kept.')

    await expect(page.getByLabel('Subject', { exact: true })).toBeDisabled()

    const storedAttempt = await page.evaluate(() => JSON.parse(localStorage.getItem('lab-equipment-booking-draft:student')).attempt)

    expect(storedAttempt).toEqual(attempts[0])

    await page.evaluate(() => { window.__testSignOutFailure = false })

    await page.getByRole('button', { name: 'Sign in again', exact: true }).click()

    await expect(page).toHaveURL(/\/login$/)

    // The browser harness mocks Auth; storage cleanup semantics have separate helper tests.
    await page.getByLabel('Email', { exact: true }).fill('student@up.edu.ph')

    await page.getByLabel('Password', { exact: true }).fill('test-password')

    await page.getByRole('button', { name: 'Log in', exact: true }).click()

    await expect(page).toHaveURL(/\/student\/booking$/)

    await expect(page.getByLabel('Subject', { exact: true })).toHaveValue('Chem 16')

    await page.getByRole('button', { name: 'Check request status', exact: true }).click()

    await expect(page.getByRole('status').filter({ hasText: 'REQ-REAUTH' })).toContainText('Approved')

    expect(attempts).toHaveLength(3)

    expect(attempts.every((attempt) => JSON.stringify(attempt) === JSON.stringify(attempts[0]))).toBe(true)
})
