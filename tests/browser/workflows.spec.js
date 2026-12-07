import { test, expect, signInAs, mockInventory, inventoryItem } from './fixtures.js'

test('student and staff routes remain separated and the staff inventory alias stays connected', async ({ page }) => {
    await mockInventory(page)

    await signInAs(page)

    await page.goto('/inventory/admin/items')

    await expect(page).toHaveURL(/\/student\/home$/)

    await page.evaluate(() => window.__setTestIdentity('staff'))

    await page.goto('/staff/inventory')

    await expect(page).toHaveURL(/\/inventory\/admin\/items$/)

    await expect(page.getByRole('button', { name: 'Add inventory item', exact: true })).toBeVisible()

    await page.goto('/staff/returns')

    await expect(page.getByRole('heading', { name: 'Process returns', exact: true })).toBeVisible()

    await page.goto('/staff/records')

    await expect(page.getByRole('heading', { name: 'Staff records', exact: true })).toBeVisible()
})

test('staff booking review renders before any booking is selected', async ({ page }) => {
    await page.route('**/api/admin/bookings?*', (route) => route.fulfill({
        json: { bookings: [], total: 0, page: 1, limit: 20, truncated: false },
    }))

    await signInAs(page, 'staff')

    await page.goto('/inventory/admin')

    await expect(page.getByRole('heading', { name: 'Booking review', exact: true })).toBeVisible()
    await expect(page.getByText('No bookings have been submitted yet.', { exact: true })).toBeVisible()
})

test('an expired reset link stays invalid with an existing login, including after refresh', async ({ page }) => {
    await signInAs(page)

    for (const suffix of ['#error=access_denied&error_code=otp_expired', '?error=access_denied']) {
        await page.goto('/reset-password' + suffix)

        await expect(page.getByText('Reset link expired or invalid', { exact: true })).toBeVisible()

        await expect(page.getByLabel('New password', { exact: true })).toHaveCount(0)

        await page.reload()

        await expect(page.getByText('Reset link expired or invalid', { exact: true })).toBeVisible()
    }
})

test('password success keeps sign-out failure feedback visible and allows retry', async ({ page }) => {
    await signInAs(page)

    await page.goto('/reset-password')

    await page.evaluate(() => {
        window.__testProviderSignOutFailure = true
        window.__testSignOutFailure = true
    })

    await page.getByLabel('New password', { exact: true }).fill('new-password-123')

    await page.getByLabel('Confirm new password', { exact: true }).fill('new-password-123')

    await page.getByRole('button', { name: 'Update password', exact: true }).click()

    await expect(page.getByRole('heading', { name: 'Password updated', exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Sign out and log in', exact: true }).click()

    await expect(page.getByRole('alert')).toHaveText('Unable to sign out. Try again.')

    await page.evaluate(() => { window.__testSignOutFailure = false })

    await page.getByRole('button', { name: 'Sign out and log in', exact: true }).click()

    await expect(page).toHaveURL(/\/login$/)
})

test('late-loading categories use the chosen type and created items retain their saved threshold', async ({ page }) => {
    let releaseCategories

    const categoryGate = new Promise((resolve) => { releaseCategories = resolve })

    let created

    await page.route('**/api/admin/categories', async (route) => {
        await categoryGate

        await route.fulfill({ json: { categories: [
            { id: 'glassware', name: 'Glassware', type: 'equipment' },
            { id: 'solvents', name: 'Solvents', type: 'chemical' },
        ] } })
    })

    await page.route('**/api/admin/inventory**', async (route) => {
        if (route.request().method() === 'POST') {
            created = route.request().postDataJSON()

            await route.fulfill({ status: 201, json: { ok: true,
                item: { id: 'new-solvent', code: created.code, name: created.name } } })

            return
        }

        const items = created ? [inventoryItem({ id: 'new-solvent', name: created.name,
            type: 'chemical', unit: 'mL', categoryName: 'Solvents', categoryId: created.categoryId,
            stock: { total: 300, available: 300, reserved: 0, checkedOut: 0, unusable: 0 },
            lowStockThreshold: created.lowStockThreshold, returnPolicy: created.returnPolicy })] : []

        await route.fulfill({ json: { items, total: items.length, page: 1, limit: 200, truncated: false } })
    })

    await signInAs(page, 'staff')

    await page.goto('/inventory/admin/items')

    await page.getByRole('button', { name: 'Add inventory item', exact: true }).click()

    const dialog = page.getByRole('dialog')

    // Change the type before its categories arrive, reproducing the original race.
    await dialog.locator('select').nth(0).selectOption('chemical')

    releaseCategories()

    await expect(dialog.getByRole('option', { name: 'Solvents', exact: true })).toBeAttached()

    await dialog.getByPlaceholder('e.g. LES-BEAKER-250ML').fill('TEST-SOLVENT')

    await dialog.getByPlaceholder('e.g. Beaker, 250 mL').fill('Test solvent')

    await dialog.locator('input[type=number]').nth(0).fill('3')

    await dialog.locator('input[type=number]').nth(1).fill('1')

    await dialog.getByRole('button', { name: 'Create item', exact: true }).click()

    await expect(page.getByRole('dialog', { name: 'Edit inventory item', exact: true })).toHaveCount(0)

    expect(created.categoryId).toBe('solvents')

    expect(created.lowStockThreshold).toBe(100)

    // A default threshold of 50 mL would incorrectly label this as low stock.
    await expect(page.locator('.ai-status-available')).toBeVisible()
})

test('item detail edits can be cancelled or saved and remain visible after reload', async ({ page }) => {
    let item = inventoryItem({ tags: ['glassware', 'borosilicate'] })
    let editCalls = 0

    await page.route('**/api/admin/inventory**', async (route) => {
        if (route.request().method() === 'PATCH') {
            editCalls += 1
            const body = route.request().postDataJSON()
            item = { ...item, ...body, updatedAt: '2026-12-01T00:01:00Z' }
            await route.fulfill({ json: { ok: true, result: {
                itemId: item.id, operationId: body.operationId, updatedAt: item.updatedAt, replayed: false,
            } } })
            return
        }

        await route.fulfill({ json: { items: [item], total: 1, page: 1, limit: 200, truncated: false } })
    })

    await signInAs(page, 'staff')
    await page.goto('/inventory/admin/items')
    await page.locator('.ai-item-button').click()

    const detail = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Edit details', exact: true }) })
    await detail.getByRole('button', { name: 'Edit details' }).click()

    let dialog = page.getByRole('dialog')
    await dialog.getByLabel('Item name').fill('Cancelled name')
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Edit inventory item', exact: true })).toHaveCount(0)
    await expect(detail.getByRole('heading', { name: 'Test beaker' })).toBeVisible()
    expect(editCalls).toBe(0)

    await detail.getByRole('button', { name: 'Edit details' }).click()
    dialog = page.getByRole('dialog')
    await dialog.getByLabel('Item name').fill('Updated beaker')
    await dialog.getByLabel('Tags').fill('glassware, updated')
    await dialog.getByRole('button', { name: 'Review changes', exact: true }).click()
    await dialog.getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Edit inventory item', exact: true })).toHaveCount(0)
    await expect(detail.getByRole('heading', { name: 'Updated beaker' })).toBeVisible()
    await expect(detail.getByText('glassware, updated', { exact: true })).toBeVisible()
    expect(item.tags).toEqual(['glassware', 'updated'])
    expect(editCalls).toBe(1)

    await page.reload()
    await page.locator('.ai-item-button').click()
    await expect(page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Edit details', exact: true }) })
        .getByRole('heading', { name: 'Updated beaker' })).toBeVisible()
    await expect(page.getByText('glassware, updated', { exact: true })).toBeVisible()
})

test('blocked edit recovery storage prevents sending metadata and locks the original intent', async ({ page }) => {
    let sent = 0

    await mockInventory(page)
    await page.route('**/api/admin/inventory/*', async (route) => {
        sent += 1
        await route.abort()
    })
    await signInAs(page, 'staff')
    await page.goto('/inventory/admin/items')
    await page.locator('.ai-item-button').click()
    await page.getByRole('button', { name: 'Edit details', exact: true }).click()
    await page.getByLabel('Item name').fill('Unsent name')

    // Simulate a shared browser blocking persistent recovery storage.
    await page.evaluate(() => {
        const setItem = Storage.prototype.setItem
        Storage.prototype.setItem = function (key, value) {
            if (key.startsWith('les-item-edit:')) throw new Error('Storage blocked')
            return setItem.call(this, key, value)
        }
    })

    await page.getByRole('button', { name: 'Review changes', exact: true }).click()
    await page.getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Edit was not sent')
    await expect(page.getByRole('button', { name: 'Review changes', exact: true })).toHaveCount(0)
    expect(sent).toBe(0)
})

for (const failure of ['lost response', 'expired session', 'unconfirmed saved receipt']) {
    test(`an item edit survives ${failure} with its original operation`, async ({ page }) => {
        let item = inventoryItem()
        const attempts = []

        await page.route('**/api/admin/inventory**', async (route) => {
            if (route.request().method() !== 'PATCH') {
                await route.fulfill({ json: { items: [item], total: 1, page: 1, limit: 200, truncated: false } })
                return
            }

            const body = route.request().postDataJSON()
            attempts.push(body)

            if (attempts.length === 1) {
                if (failure === 'lost response' || failure === 'unconfirmed saved receipt') {
                    // The save committed, but the browser did not receive its receipt.
                    item = { ...item, name: body.name, updatedAt: '2026-12-05T01:00:00Z' }

                    if (failure === 'unconfirmed saved receipt') {
                        await route.fulfill({ status: 503, json: { error: { code: 'EDIT_UNCERTAIN',
                            message: 'Unable to confirm the edit. Retry this same change safely.' } } })
                    } else {
                        await route.abort('connectionreset')
                    }
                } else {
                    await route.fulfill({ status: 401, json: { error: { code: 'SESSION_EXPIRED', message: 'Sign in again.' } } })
                }
                return
            }

            item = { ...item, name: body.name, updatedAt: '2026-12-05T01:00:00Z' }
            await route.fulfill({ json: { ok: true, result: {
                itemId: item.id, operationId: body.operationId, updatedAt: item.updatedAt, replayed: failure !== 'expired session',
            } } })
        })

        await signInAs(page, 'staff')
        await page.goto('/inventory/admin/items')
        await page.locator('.ai-item-button').click()
        await page.getByRole('button', { name: 'Edit details', exact: true }).click()
        await page.getByLabel('Item name').fill('Recovered beaker')
        await page.getByRole('button', { name: 'Review changes', exact: true }).click()
    await page.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Retry confirmation', exact: true })).toBeEnabled()

        // A rejected receipt must recover without restarting the browser after the save commits.
        if (failure !== 'unconfirmed saved receipt') {
            // Reload replaces component state; recovery must come from durable account storage.
            await page.reload()

            await page.locator('.ai-item-button').click()

            await page.getByRole('button', { name: 'Edit details', exact: true }).click()
        }
        await expect(page.getByRole('dialog').getByText('Recovered beaker', { exact: true })).toBeVisible()
        await page.getByRole('button', { name: 'Retry confirmation', exact: true }).click()
        await expect(page.getByRole('dialog', { name: 'Edit inventory item', exact: true })).toHaveCount(0)
        expect(attempts).toHaveLength(2)
        expect(attempts[1]).toEqual(attempts[0])
        await expect(page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Edit details', exact: true }) })
            .getByRole('heading', { name: 'Recovered beaker', exact: true })).toBeVisible()
    })
}

test('sorting preserves staff edits and a version conflict cannot be bypassed by sorting again', async ({ page }) => {
    const booking = {
        id: '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc', request_no: 'REQ-TEST',
        created_at: '2026-11-30T00:00:00Z', updated_at: '2026-11-30T00:00:00Z',
        requester_snapshot: { name: 'Test Student', id_number: 'TEST-1', email: 'test@up.edu.ph', requester_type: 'undergraduate' },
        subject: 'Chem 16', purpose: 'Research', borrow_date: '2026-12-01', return_date: '2026-12-02', status: 'pending',
    }

    await page.route('**/api/admin/bookings?*', (route) => route.fulfill({
        json: { bookings: [booking], total: 1, page: 1, limit: 20, truncated: false },
    }))

    await page.route('**/api/admin/bookings/*', (route) => route.fulfill({ json: { booking: { ...booking,
        lines: [{ id: 'line', item_name: 'Test beaker', unit: 'pcs', quantity_scale: 100, qty_requested: 300,
            qty_approved: 0, item: { available: 600, is_active: true, category: { name: 'Glassware', is_active: true } } }],
    } } }))

    await page.route('**/api/admin/bookings/*/decision', (route) => route.fulfill({
        status: 409, json: { error: { message: 'This booking has changed. Refresh bookings before reviewing it again.' } },
    }))

    await signInAs(page, 'staff')

    await page.goto('/inventory/admin')

    const allocation = page.getByRole('spinbutton', { name: 'Approve quantity of Test beaker' })

    await allocation.fill('2')

    await page.getByRole('textbox').fill('Keep these remarks')

    await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('borrow_date')

    await expect(allocation).toHaveValue('2')

    await expect(page.getByRole('textbox')).toHaveValue('Keep these remarks')

    await page.getByRole('button', { name: /Approve request/ }).click()

    await expect(page.getByText('Refresh bookings before submitting another decision.', { exact: true })).toBeVisible()

    await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption('return_date')

    await expect(page.getByRole('button', { name: /Approve request/ })).toBeDisabled()
})

test('a lost submission response retries with the same key and accepts an already reviewed booking', async ({ page }) => {
    await mockInventory(page)

    const attempts = []

    await page.route('**/api/bookings', async (route) => {
        attempts.push(route.request().postDataJSON())

        if (attempts.length === 1) {
            await route.abort('connectionreset')
        } else {
            await route.fulfill({ json: { reference: 'REQ-ALREADY-SAVED', status: 'Approved', replayed: true } })
        }
    })

    await signInAs(page)

    await page.goto('/student/booking')

    await page.getByRole('button', { name: 'Add item', exact: true }).click()

    await page.getByRole('button', { name: 'Add Test beaker', exact: true }).click()

    await page.getByRole('button', { name: 'Close', exact: true }).click()

    await page.getByLabel('Subject', { exact: true }).fill('Chem 16')

    await page.getByLabel('Purpose', { exact: true }).selectOption('Research')

    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10)

    await page.getByLabel('Borrowing date', { exact: true }).fill(tomorrow)

    await page.getByLabel('Return date', { exact: true }).fill(tomorrow)

    await page.getByRole('button', { name: 'Submit request', exact: true }).click()

    await expect(page.getByRole('alert')).toContainText('Could not reach the server')

    // Closing the tab drops sessionStorage; the account-scoped draft must still hold the retry key.
    await page.evaluate(() => sessionStorage.clear())

    await page.reload()

    await expect(page.getByRole('alert').filter({ hasText: "We couldn't confirm your last request" })).toBeVisible()

    await expect(page.getByLabel('Subject', { exact: true })).toBeDisabled()

    await page.getByRole('button', { name: 'Check request status', exact: true }).click()

    await expect(page.getByRole('heading', { name: 'Request saved', exact: true })).toBeVisible()

    expect(attempts).toHaveLength(2)

    expect(attempts[1]).toEqual(attempts[0])

    await expect(page.getByRole('status').filter({ hasText: 'REQ-ALREADY-SAVED' })).toContainText('Approved')
})
