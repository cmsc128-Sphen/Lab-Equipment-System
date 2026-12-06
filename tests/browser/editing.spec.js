import { test, expect, signInAs, inventoryItem, mockInventory } from './fixtures.js'

const requestId = 'e730d6be-ec37-44d2-9ac1-28deed60a130'
const detailPath = `/student/requests/${requestId}`
const editPath = `${detailPath}/edit`
const reference = 'REQ-EDIT'
const version = '2026-11-30T00:00:00.123456Z'
const nextVersion = '2026-11-30T00:01:00.123457Z'
const staleMessage = 'This request changed after you opened it. Review the saved details, then save your changes again.'
const reviewedMessage = 'Lab staff have already reviewed this request, so it can no longer be changed. Your changes were not saved.'

async function mockRequest(page, { status = 'pending', onPut } = {}) {
    const item = inventoryItem()
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
    const request = {
        id: requestId, request_no: reference, created_at: version, updated_at: version, status,
        subject: 'Original subject', purpose: 'Custom study', borrow_date: tomorrow, return_date: tomorrow,
        items: [{ id: 'line', item_id: item.id, item_name: item.name, unit: item.unit,
            quantity_scale: 100, qty_requested: 200, qty_approved: status === 'approved' ? 200 : 0 }],
    }
    const attempts = []

    await mockInventory(page, [item])

    await page.route(new RegExp(`/api/bookings/${requestId}(?:/activity)?$`), async (route) => {
        if (route.request().method() === 'GET') {
            await route.fulfill({ json: { request } })
            return
        }

        expect(route.request().method()).toBe('PUT')
        attempts.push(route.request().postData())

        if (onPut && await onPut(route, request, attempts.length)) return

        const body = route.request().postDataJSON()
        request.subject = body.subject
        request.items[0].qty_requested = body.items[0].quantity
        request.updated_at = nextVersion

        await route.fulfill({ json: {
            id: requestId, reference, status: 'Pending', updatedAt: request.updated_at, revision: 1, replayed: false,
        } })
    })

    await signInAs(page)

    return { attempts, item, tomorrow }
}

const subject = (page) => page.getByLabel('Subject', { exact: true })
const save = (page) => page.getByRole('button', { name: 'Save changes', exact: true })
const savedVersion = (page) => page.getByRole('status', { name: 'Saved version' })
const confirmation = (page) => page.getByRole('status').filter({ has: page.getByRole('heading', { name: 'Changes saved' }) })

test('a Pending request can be edited in place and keeps its reference', async ({ page }) => {
    const { attempts, item, tomorrow } = await mockRequest(page)

    await page.goto(detailPath)
    await page.getByRole('link', { name: 'Edit request', exact: true }).click()

    await expect(page.getByRole('heading', { name: `Edit request ${reference}` })).toBeVisible()
    await expect(subject(page)).toHaveValue('Original subject')
    await expect(page.getByLabel('Purpose', { exact: true })).toHaveValue('Other')
    await expect(page.getByLabel('Specify purpose', { exact: true })).toHaveValue('Custom study')
    await expect(page.getByLabel('Borrowing date', { exact: true })).toHaveValue(tomorrow)
    await expect(page.getByLabel('Return date', { exact: true })).toHaveValue(tomorrow)

    await page.getByRole('button', { name: 'Edit Test beaker', exact: true }).click()
    const quantity = page.getByLabel('Quantity (pcs)', { exact: true })
    await expect(quantity).toHaveValue('2')
    await quantity.fill('3')
    await subject(page).fill('Edited subject')
    await save(page).click()

    await expect(confirmation(page)).toContainText(`${reference} · Status: Pending`)
    await expect(confirmation(page)).toBeFocused()
    expect(attempts).toHaveLength(1)
    expect(JSON.parse(attempts[0])).toEqual({
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
        expectedUpdatedAt: version,
        subject: 'Edited subject', purpose: 'Custom study', borrowDate: tomorrow, returnDate: tomorrow,
        items: [{ inventoryId: item.id, quantity: 300 }],
    })

    await page.getByRole('button', { name: 'Back to request', exact: true }).click()
    await expect(page).toHaveURL(detailPath)
    await expect(page.getByRole('heading', { name: `Request ${reference}`, exact: true })).toBeVisible()
    await expect(page.getByText('Edited subject', { exact: true })).toBeVisible()
})

test('saving unchanged details shows actionable feedback without sending a PUT', async ({ page }) => {
    const { attempts } = await mockRequest(page)

    await page.goto(editPath)
    await save(page).click()

    const alert = page.getByRole('alert').filter({ hasText: 'No changes to save. Change a detail or an item first.' })
    await expect(alert).toBeVisible()
    await expect(alert).toBeFocused()
    expect(attempts).toHaveLength(0)
})

test('a stale edit keeps the fields and uses the refreshed version on the next deliberate save', async ({ page }) => {
    const { attempts } = await mockRequest(page, {
        async onPut(route, request, count) {
            if (count !== 1) return false
            request.subject = 'New saved subject'
            request.updated_at = nextVersion
            await route.fulfill({ status: 409, json: { error: { code: 'BOOKING_EDIT_STALE', message: staleMessage } } })
            return true
        },
    })

    await page.goto(editPath)
    await subject(page).fill('My edited subject')
    await page.getByRole('button', { name: 'Edit Test beaker', exact: true }).click()
    await page.getByLabel('Quantity (pcs)', { exact: true }).fill('3')
    await save(page).click()

    await expect(page.getByRole('alert')).toContainText(staleMessage)
    await expect(savedVersion(page)).toContainText('New saved subject')
    await expect(savedVersion(page)).toContainText('Custom study')
    await expect(savedVersion(page)).toContainText('Test beaker · 2 pcs')
    await expect(subject(page)).toHaveValue('My edited subject')
    await expect(page.getByLabel('Quantity (pcs)', { exact: true })).toHaveValue('3')
    expect(attempts).toHaveLength(1)

    await save(page).click()
    await expect(confirmation(page)).toBeVisible()
    expect(attempts).toHaveLength(2)
    expect(JSON.parse(attempts[0]).expectedUpdatedAt).toBe(version)
    expect(JSON.parse(attempts[1]).expectedUpdatedAt).toBe(nextVersion)
})

test('staff review during an edit shows the saved Approved version and keeps the student input', async ({ page }) => {
    const { attempts } = await mockRequest(page, {
        async onPut(route, request) {
            request.status = 'approved'
            request.updated_at = nextVersion
            await route.fulfill({ status: 409, json: { error: { code: 'BOOKING_NOT_EDITABLE', message: reviewedMessage } } })
            return true
        },
    })

    await page.goto(editPath)
    await subject(page).fill('My edited subject')
    await save(page).click()

    await expect(page.getByRole('alert')).toContainText(reviewedMessage)
    await expect(savedVersion(page)).toContainText('Approved')
    await expect(savedVersion(page)).toContainText('Original subject')
    await expect(subject(page)).toHaveValue('My edited subject')
    expect(attempts).toHaveLength(1)
})

test('a lost revision response restores locked edits and replays an identical PUT after reload', async ({ page }) => {
    const { attempts } = await mockRequest(page, {
        async onPut(route, request, count) {
            if (count === 1) {
                request.subject = route.request().postDataJSON().subject
                request.updated_at = nextVersion
                await route.abort('connectionreset')
            } else {
                await route.fulfill({ json: {
                    id: requestId, reference, status: 'Pending', updatedAt: nextVersion, revision: 1, replayed: true,
                } })
            }
            return true
        },
    })

    await page.goto(editPath)
    await subject(page).fill('Saved before the response was lost')
    await save(page).click()

    const recovery = page.getByRole('alert').filter({ hasText: "We couldn't confirm your changes were saved" })
    await expect(recovery).toBeVisible()
    expect(attempts).toHaveLength(1)
    await page.reload()

    await expect(recovery).toBeFocused()
    await expect(subject(page)).toHaveValue('Saved before the response was lost')
    await expect(subject(page)).toBeDisabled()
    await expect(page.getByLabel('Purpose', { exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Discard changes', exact: true })).toBeVisible()
    expect(attempts).toHaveLength(1)

    await page.getByRole('button', { name: 'Check request status', exact: true }).click()
    await expect(confirmation(page)).toContainText(reference)
    expect(attempts).toHaveLength(2)
    expect(attempts[1]).toBe(attempts[0])
})

test('an Approved request has no edit link and cannot be edited by direct navigation', async ({ page }) => {
    const { attempts } = await mockRequest(page, { status: 'approved' })

    await page.goto(detailPath)
    await expect(page.getByRole('heading', { name: `Request ${reference}`, exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Edit request', exact: true })).toHaveCount(0)

    await page.goto(editPath)
    await expect(page.getByRole('status').filter({ hasText: 'This request is Approved, so it can no longer be changed.' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'View request' })).toHaveAttribute('href', detailPath)
    await expect(save(page)).toHaveCount(0)
    expect(attempts).toHaveLength(0)
})
