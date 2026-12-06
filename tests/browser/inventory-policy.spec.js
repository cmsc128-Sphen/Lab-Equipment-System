import { test, expect, signInAs, inventoryItem } from './fixtures.js'

function auditEvent(itemId, action, reason, id) {
    return {
        id,
        item_id: itemId,
        action,
        actor_name: 'Test User',
        reason,
        created_at: '2026-12-01T00:01:00Z',
    }
}

test('rationing retries the persisted policy payload after an unknown result', async ({ page }) => {
    const itemId = '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc'
    let item = inventoryItem()
    let calls = []
    let events = []

    await page.route('**/api/admin/inventory**', async (route) => {
        const url = new URL(route.request().url())

        if (url.pathname.endsWith('/audit')) {
            await route.fulfill({ json: { entries: events, total: events.length, page: 1, limit: 20, truncated: false } })
            return
        }

        if (route.request().method() === 'PATCH') {
            const body = route.request().postDataJSON()
            calls.push(body)
            item = {
                ...item,
                rationed: body.isRationed,
                rationLimit: body.rationLimit,
                rationExplanation: body.rationNote,
                updatedAt: '2026-12-01T00:01:00Z',
            }
            events = [auditEvent(itemId, 'rationing_changed', body.reason, '30000000-0000-4000-8000-000000000001')]

            if (calls.length === 1) {
                await route.abort('connectionreset')
                return
            }

            await route.fulfill({ json: { ok: true, result: {
                itemId, operationId: body.operationId, updatedAt: item.updatedAt, replayed: true,
                policy: { isRationed: true, rationLimit: body.rationLimit, rationNote: body.rationNote },
            } } })
            return
        }

        await route.fulfill({ json: { items: [item], total: 1, page: 1, limit: 200, truncated: false } })
    })

    await signInAs(page, 'staff')
    await page.goto('/inventory/admin/items')
    await page.locator('.ai-item-button').click()
    let detail = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Edit details', exact: true }) })
    await detail.getByRole('button', { name: 'Rationing', exact: true }).click()

    let dialog = page.getByRole('dialog')
    await dialog.getByRole('combobox', { name: 'Rationing', exact: true }).selectOption('on')
    await dialog.getByLabel('Policy note').fill('Limit each request to two pieces.')
    await dialog.getByLabel('Reason').fill('Protect remaining stock')
    await dialog.getByLabel('Maximum per booking (pcs)').fill('2.5')
    await dialog.getByRole('button', { name: 'Review changes' }).click()
    await expect(dialog.getByRole('alert')).toContainText('whole-number')
    await dialog.getByLabel('Maximum per booking (pcs)').fill('2')
    await dialog.getByRole('button', { name: 'Review changes' }).click()
    await dialog.getByRole('button', { name: 'Confirm change' }).click()
    await expect(dialog.getByRole('status')).toContainText('may already be complete')
    expect(calls).toHaveLength(1)

    await page.reload()
    await page.locator('.ai-item-button').click()
    detail = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Edit details', exact: true }) })
    await detail.getByRole('button', { name: 'Rationing', exact: true }).click()
    dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('button', { name: 'Check saved change' })).toBeEnabled()
    await dialog.getByRole('button', { name: 'Check saved change' }).click()

    await expect(page.getByRole('button', { name: 'Edit details', exact: true })).toBeVisible()
    await expect(page.getByRole('dialog').getByRole('status')).toContainText('Inventory change saved.')
    await page.getByRole('button', { name: 'View history', exact: true }).click()
    await expect(page.getByText('Protect remaining stock', { exact: true })).toBeVisible()
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual(calls[0])
    expect(item.rationLimit).toBe(200)
})

test('retirement and reactivation require confirmation and preserve stock buckets', async ({ page }) => {
    const itemId = '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc'
    const originalStock = { total: 600, available: 200, reserved: 100, checkedOut: 200, unusable: 100 }
    let item = inventoryItem({ stock: originalStock })
    const calls = []
    let events = []

    await page.route('**/api/admin/inventory**', async (route) => {
        const url = new URL(route.request().url())

        if (url.pathname.endsWith('/audit')) {
            await route.fulfill({ json: { entries: events, total: events.length, page: 1, limit: 20, truncated: false } })
            return
        }

        if (route.request().method() === 'PATCH') {
            const body = route.request().postDataJSON()
            calls.push(body)
            item = { ...item, isActive: body.isActive, updatedAt: `2026-12-01T00:0${calls.length}:00Z` }
            events = [auditEvent(itemId, body.isActive ? 'reactivated' : 'retired', body.reason,
                `30000000-0000-4000-8000-00000000000${calls.length}`), ...events]
            await route.fulfill({ json: { ok: true, result: {
                itemId, operationId: body.operationId, updatedAt: item.updatedAt,
                isActive: body.isActive,
                auditId: `30000000-0000-4000-8000-00000000000${calls.length}`, replayed: false,
            } } })
            return
        }

        await route.fulfill({ json: { items: [item], total: 1, page: 1, limit: 200, truncated: false } })
    })

    await signInAs(page, 'staff')
    await page.goto('/inventory/admin/items')
    await page.locator('.ai-item-button').click()
    let detail = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Edit details', exact: true }) })
    await detail.getByRole('button', { name: 'Retire item' }).click()
    let dialog = page.getByRole('dialog')
    await expect(dialog.getByText(/Existing requests, returns and records are preserved/)).toBeVisible()
    await dialog.getByLabel('Reason').fill('Removed for inspection')
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    expect(calls).toHaveLength(0)

    await detail.getByRole('button', { name: 'Retire item' }).click()
    dialog = page.getByRole('dialog')
    await dialog.getByLabel('Reason').fill('Removed for inspection')
    await dialog.getByRole('button', { name: 'Review changes' }).click()
    await dialog.getByRole('button', { name: 'Confirm change' }).click()
    await expect(page.getByRole('button', { name: 'Edit details', exact: true })).toBeVisible()
    await expect(detail.getByRole('button', { name: 'Reactivate item' })).toBeVisible()

    await detail.getByRole('button', { name: 'Reactivate item' }).click()
    dialog = page.getByRole('dialog')
    await expect(dialog.getByText(/Only healthy available stock can be requested/)).toBeVisible()
    await dialog.getByLabel('Reason').fill('Inspection completed')
    await dialog.getByRole('button', { name: 'Review changes' }).click()
    await dialog.getByRole('button', { name: 'Confirm change' }).click()
    await expect(page.getByRole('button', { name: 'Edit details', exact: true })).toBeVisible()
    await expect(detail.getByRole('button', { name: 'Retire item' })).toBeVisible()
    await page.getByRole('button', { name: 'View history', exact: true }).click()
    await expect(detail.getByText('Inspection completed', { exact: true })).toBeVisible()
    expect(calls).toHaveLength(2)
    expect(calls.map(({ isActive }) => isActive)).toEqual([false, true])
    expect(item.stock).toEqual(originalStock)
})

test('chemical policies use hundredths and disabling removes the cap and note', async ({ page }) => {
    const itemId = '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc'
    let item = inventoryItem({ type: 'chemical', unit: 'mL', rationed: false })
    const calls = []
    let events = []

    await page.route('**/api/admin/inventory**', async (route) => {
        const url = new URL(route.request().url())

        if (url.pathname.endsWith('/audit')) {
            await route.fulfill({ json: { entries: events, total: events.length, page: 1, limit: 20, truncated: false } })
            return
        }

        if (route.request().method() === 'PATCH') {
            const body = route.request().postDataJSON()
            calls.push(body)
            item = {
                ...item,
                rationed: body.isRationed,
                rationLimit: body.rationLimit,
                rationExplanation: body.rationNote,
                updatedAt: `2026-12-01T00:0${calls.length}:00Z`,
            }
            const auditId = `30000000-0000-4000-8000-00000000000${calls.length}`
            events = [auditEvent(itemId, 'rationing_changed', body.reason, auditId), ...events]
            await route.fulfill({ json: { ok: true, result: {
                itemId, operationId: body.operationId, updatedAt: item.updatedAt, replayed: false,
                policy: { isRationed: body.isRationed, rationLimit: body.rationLimit, rationNote: body.rationNote },
            } } })
            return
        }

        await route.fulfill({ json: { items: [item], total: 1, page: 1, limit: 200, truncated: false } })
    })

    await signInAs(page, 'staff')
    await page.goto('/inventory/admin/items')
    await page.locator('.ai-item-button').click()
    const detail = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Edit details', exact: true }) })
    await detail.getByRole('button', { name: 'Rationing', exact: true }).click()

    let dialog = page.getByRole('dialog')
    await dialog.getByRole('combobox', { name: 'Rationing', exact: true }).selectOption('on')
    await dialog.getByLabel('Maximum per booking (mL)').fill('1.25')
    await dialog.getByLabel('Policy note').fill('Use measured chemical units.')
    await dialog.getByLabel('Reason').fill('Preserve chemical supply')
    await dialog.getByRole('button', { name: 'Review changes' }).click()
    await dialog.getByRole('button', { name: 'Confirm change' }).click()
    await expect(page.getByRole('button', { name: 'Edit details', exact: true })).toBeVisible()
    expect(calls[0].rationLimit).toBe(125)

    await detail.getByRole('button', { name: 'Rationing', exact: true }).click()
    dialog = page.getByRole('dialog')
    await dialog.getByRole('combobox', { name: 'Rationing', exact: true }).selectOption('off')
    await dialog.getByLabel('Reason').fill('Remove temporary restriction')
    await dialog.getByRole('button', { name: 'Review changes' }).click()
    await dialog.getByRole('button', { name: 'Confirm change' }).click()
    await expect(page.getByRole('button', { name: 'Edit details', exact: true })).toBeVisible()

    expect(calls).toHaveLength(2)
    expect(calls[1]).toMatchObject({ isRationed: false, rationLimit: null, rationNote: '' })
    expect(item.rationLimit).toBeNull()
    expect(item.rationExplanation).toBe('')
})

test('a lifecycle change is not sent until its recovery copy is persisted', async ({ page }) => {
    let mutations = 0

    await page.route('**/api/admin/inventory**', async (route) => {
        const url = new URL(route.request().url())
        if (route.request().method() === 'PATCH') mutations += 1
        if (url.pathname.endsWith('/audit')) {
            await route.fulfill({ json: { entries: [], total: 0, page: 1, limit: 20, truncated: false } })
            return
        }
        await route.fulfill({ json: { items: [inventoryItem()], total: 1, page: 1, limit: 200, truncated: false } })
    })

    await signInAs(page, 'staff')
    await page.goto('/inventory/admin/items')
    await page.locator('.ai-item-button').click()
    const detail = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Edit details', exact: true }) })
    await detail.getByRole('button', { name: 'Rationing', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('combobox', { name: 'Rationing', exact: true }).selectOption('on')
    await dialog.getByLabel('Maximum per booking (pcs)').fill('2')
    await dialog.getByLabel('Policy note').fill('Limited availability.')
    await dialog.getByLabel('Reason').fill('Protect remaining stock')

    await page.evaluate(() => {
        const original = Storage.prototype.setItem
        Storage.prototype.setItem = function (key, value) {
            if (key.startsWith('les-inventory-management:')) throw new Error('Storage blocked')
            return original.call(this, key, value)
        }
    })

    await dialog.getByRole('button', { name: 'Review changes' }).click()
    await dialog.getByRole('button', { name: 'Confirm change' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Storage blocked')
    await expect(dialog.getByRole('button', { name: 'Confirm change' })).toBeEnabled()
    expect(mutations).toBe(0)
})
