import { test, expect, signInAs, inventoryItem } from './fixtures.js'

const incidentId = '5f2a0475-8759-41a6-b0d2-58de0ff0fafe'

async function inventory(page, { loseFirstResponse = false } = {}) {
    let item = inventoryItem({ stock: { total: 600, available: 500, reserved: 0, checkedOut: 0, unusable: 100 } })

    const attempts = []

    await page.route('**/api/admin/inventory**', async (route) => {
        const url = new URL(route.request().url())

        if (route.request().method() === 'GET') {
            if (url.pathname.endsWith('/damage')) {
                await route.fulfill({ json: { incidents: [{ id: incidentId, item_id: item.id, qty_unresolved: 100,
                    updated_at: '2026-12-01T00:00:00Z', notes: 'Chipped rim', source: { request_id: item.id, return_no: 'RET-1' } }], total: 1, page: 1, limit: 20 } })
            } else if (url.pathname.endsWith('/audit')) await route.fulfill({ json: { entries: [], total: 0, page: 1, limit: 20 } })
            else await route.fulfill({ json: { items: [item], total: 1, page: 1, limit: 200, truncated: false } })

            return
        }

        const payload = route.request().postDataJSON()

        attempts.push(payload)

        item = { ...item, updatedAt: '2026-12-06T00:00:00Z' }

        const result = { itemId: item.id, operationId: payload.operationId, updatedAt: item.updatedAt, replayed: attempts.length > 1 }

        if (url.pathname.endsWith('/active')) {
            item.isActive = payload.isActive

            result.isActive = payload.isActive
        } else if (url.pathname.endsWith('/rationing')) {
            Object.assign(item, { isRationed: payload.isRationed, rationLimit: payload.rationLimit, rationNote: payload.rationNote })

            result.policy = { isRationed: payload.isRationed, rationLimit: payload.rationLimit, rationNote: payload.rationNote }
        } else {
            Object.assign(result, { incidentId, action: payload.action, quantity: payload.quantity })

            item.stock = { ...item.stock, available: 600, unusable: 0 }
        }

        if (loseFirstResponse && attempts.length === 1) await route.abort('connectionreset')
        else await route.fulfill({ json: { ok: true, result } })
    })

    await signInAs(page, 'staff')

    await page.goto('/inventory/admin/items')

    await page.getByRole('searchbox').fill('beaker')

    await page.locator('.ai-item-button').click()

    return attempts
}

test('inventory uses a single details modal and preserves the search through retirement and reactivation', async ({ page }) => {
    const attempts = await inventory(page)

    await expect(page.getByRole('dialog')).toHaveCount(1)

    await page.getByRole('button', { name: 'Retire item', exact: true }).click()

    await page.getByLabel('Reason', { exact: true }).fill('Replaced glassware set')

    await page.getByRole('button', { name: 'Review changes' }).click()

    expect(attempts).toHaveLength(0)

    await page.getByRole('button', { name: 'Confirm change' }).click()

    await expect(page.getByRole('dialog').getByText('Retired', { exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Reactivate item', exact: true }).click()

    await page.getByLabel('Reason', { exact: true }).fill('Inspected and approved for use')

    await page.getByRole('button', { name: 'Review changes' }).click()

    await page.getByRole('button', { name: 'Confirm change' }).click()

    await expect(page.getByRole('button', { name: 'Retire item', exact: true })).toBeVisible()

    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()

    await expect(page.getByRole('searchbox')).toHaveValue('beaker')

    expect(attempts.map((entry) => entry.isActive)).toEqual([false, true])
})

test('rationing reviews the policy and restores the exact saved operation after a lost response', async ({ page }) => {
    const attempts = await inventory(page, { loseFirstResponse: true })

    await page.getByRole('button', { name: 'Rationing', exact: true }).click()

    await page.getByRole('combobox', { name: 'Rationing', exact: true }).selectOption('on')

    await page.getByLabel('Maximum per booking').fill('2')

    await page.getByLabel('Policy note').fill('Share available glassware')

    await page.getByLabel('Reason', { exact: true }).fill('Limited laboratory supply')

    await page.getByRole('button', { name: 'Review changes' }).click()

    await page.getByRole('button', { name: 'Confirm change' }).click()

    await expect(page.getByRole('button', { name: 'Check saved change' })).toBeEnabled()

    await page.reload()

    await page.locator('.ai-item-button').click()

    await page.getByRole('button', { name: 'Rationing', exact: true }).click()

    await page.getByRole('button', { name: 'Check saved change' }).click()

    await expect(page.getByRole('button', { name: 'Edit details', exact: true })).toBeVisible()

    expect(attempts).toHaveLength(2)

    expect(attempts[1]).toEqual(attempts[0])

    expect(attempts[0].rationLimit).toBe(200)
})

test('repair uses a specific incident and previews the stock change before saving', async ({ page }) => {
    const attempts = await inventory(page)

    await page.getByRole('button', { name: 'Repair / dispose', exact: true }).click()

    await page.getByLabel('Damage incident').selectOption(incidentId)

    await page.getByLabel('Quantity (pcs)').fill('1')

    await page.getByLabel('Repair / inspection reason').fill('Cleaned and verified safe')

    await page.getByRole('button', { name: 'Review changes' }).click()

    await expect(page.getByText('1 pcs moves from damaged to available')).toBeVisible()

    await page.getByRole('button', { name: 'Confirm change' }).click()

    await expect(page.getByRole('button', { name: 'Edit details', exact: true })).toBeVisible()

    expect(attempts[0].expectedUpdatedAt).toBe('2026-12-01T00:00:00Z')

    expect(attempts[0].expectedItemUpdatedAt).toBe('2026-11-30T00:00:00Z')

    expect(attempts[0].quantity).toBe(100)
})

test('inventory details fit desktop and phone viewports with a scrollable modal', async ({ page }) => {
    await inventory(page)

    for (const [width, height] of [[1440, 900], [1920, 1080], [390, 844]]) {
        await page.setViewportSize({ width, height })

        const bounds = await page.getByRole('dialog').boundingBox()

        expect(bounds.x).toBeGreaterThanOrEqual(0)

        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width)

        expect(bounds.height).toBeLessThanOrEqual(height)

        await page.screenshot({ path: `test-results/inventory-details-${width}.png` })
    }
})
