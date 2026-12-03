import { test, expect, signInAs, inventoryItem, mockInventory } from './fixtures.js'

const requestId = 'e730d6be-ec37-44d2-9ac1-28deed60a130'
const detailPath = `/student/requests/${requestId}`
const reference = 'REQ-CANCEL'
const reviewedMessage = 'This request can no longer be cancelled. Refresh to see its current status.'
const conflictMessage = 'This request changed after you opened it. Refresh, then try again.'

async function mockCancellation(page, { staff = false, status = 'pending', onPost } = {}) {
    const now = new Date()
    const version = new Date(now.getTime() - 60_000).toISOString()
    const nextVersion = now.toISOString()
    const today = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: 'Asia/Manila' }).format(now)
    const day = (offset) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10)
    const item = inventoryItem()
    const booking = {
        id: requestId, request_no: reference, created_at: version, updated_at: version, status,
        subject: 'Test subject', purpose: 'Research', borrow_date: today, return_date: day(1),
        requester_snapshot: { name: 'Test Student', id_number: 'MOCK-001', email: 'demo@example.invalid', requester_type: 'undergraduate' },
    }
    const line = {
        id: 'line', item_id: item.id, item_name: item.name, unit: item.unit, quantity_scale: 100,
        qty_requested: 200, qty_approved: staff ? 200 : 0,
        item: { available: item.stock.available, is_active: true, category: { name: item.categoryName, is_active: true } },
    }
    const api = staff ? '/api/admin/bookings' : '/api/bookings'
    const attempts = []

    await page.clock.setFixedTime(now)
    await mockInventory(page, [item])

    if (staff) {
        await page.route(`**${api}?*`, (route) => route.fulfill({
            json: { bookings: [booking], total: 1, page: 1, limit: 20, truncated: false },
        }))
    }

    await page.route(staff ? `**${api}/${requestId}` : `**${api}/${requestId}/activity`, (route) => route.fulfill({
        json: staff ? { booking: { ...booking, lines: [line] } } : { request: { ...booking, items: [line] } },
    }))

    await page.route(`**${api}/${requestId}/cancel`, async (route) => {
        expect(route.request().method()).toBe('POST')
        const body = route.request().postDataJSON()
        attempts.push(body)

        if (onPost) return onPost(route, booking, nextVersion)

        Object.assign(booking, {
            status: 'cancelled', updated_at: nextVersion,
            cancellation_kind: body.action === 'expire' ? 'expired' : 'cancelled',
            cancellation_reason: body.reason, cancelled_by_owner: !staff, cancelled_at: now.toISOString(),
        })
        return route.fulfill({ json: {
            id: requestId, reference, status: 'Cancelled', kind: booking.cancellation_kind,
            updatedAt: nextVersion, released: staff ? 1 : 0,
        } })
    })

    await signInAs(page, staff ? 'staff' : 'student')
    await page.goto(staff ? '/inventory/admin' : detailPath)

    return { attempts, booking, day, version }
}

const studentCancel = (page) => page.getByRole('button', { name: 'Cancel request', exact: true })
const confirmation = (page) => page.getByRole('region', { name: `Cancel request ${reference}?` })
const staffCancel = (page) => page.getByRole('button', { name: 'Cancel booking', exact: true })
const expire = (page) => page.getByRole('button', { name: 'Expire unclaimed', exact: true })
const staffReason = (page) => page.getByLabel('Cancellation reason (required)', { exact: true })
const feedback = (page, role, message) => page.getByRole(role).filter({ hasText: message })

test('student cancels a Pending request with its loaded version and sees the saved reason', async ({ page }) => {
    const { attempts, version } = await mockCancellation(page)

    await studentCancel(page).click()
    const region = confirmation(page)
    await expect(region.getByRole('heading')).toBeFocused()
    await region.getByLabel('Reason (optional)', { exact: true }).fill('Plans changed')
    await studentCancel(region).click()

    await expect(feedback(page, 'status', 'Request cancelled.')).toBeFocused()
    await expect(page.getByText('Cancelled', { exact: true })).toBeVisible()
    await expect(page.getByText(/^Cancelled by you on .+\.$/)).toBeVisible()
    await expect(page.getByText('Reason: Plans changed', { exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Edit request', exact: true })).toHaveCount(0)
    await expect(studentCancel(page)).toHaveCount(0)
    expect(attempts).toEqual([{ expectedUpdatedAt: version, reason: 'Plans changed' }])
})

test('keeping a request closes the confirmation and restores focus without sending a cancellation', async ({ page }) => {
    const { attempts } = await mockCancellation(page)

    await studentCancel(page).click()
    await expect(confirmation(page).getByRole('heading')).toBeFocused()
    await page.getByRole('button', { name: 'Keep request', exact: true }).click()

    await expect(confirmation(page)).toHaveCount(0)
    await expect(studentCancel(page)).toBeFocused()
    expect(attempts).toHaveLength(0)
})

test('a reviewed request shows the cancellation rejection and reloads the Approved version', async ({ page }) => {
    const { attempts } = await mockCancellation(page, {
        onPost(route, booking, nextVersion) {
            Object.assign(booking, { status: 'approved', updated_at: nextVersion })
            return route.fulfill({ status: 409, json: { error: { code: 'BOOKING_NOT_CANCELLABLE', message: reviewedMessage } } })
        },
    })

    await studentCancel(page).click()
    await confirmation(page).getByLabel('Reason (optional)', { exact: true }).fill('Plans changed')
    await studentCancel(confirmation(page)).click()

    await expect(feedback(page, 'alert', reviewedMessage)).toBeFocused()
    await expect(page.locator('.student-request-status', { hasText: 'Approved' })).toBeVisible()
    await expect(studentCancel(page)).toHaveCount(0)
    expect(attempts).toHaveLength(1)
})

test('staff must enter a reason before cancelling a Ready booking', async ({ page }) => {
    const { attempts, version } = await mockCancellation(page, { staff: true, status: 'ready' })

    await staffCancel(page).click()
    await expect(feedback(page, 'alert', 'Enter a reason before cancelling this booking.')).toBeFocused()
    expect(attempts).toHaveLength(0)

    await staffReason(page).fill('Booking no longer needed')
    await staffCancel(page).click()

    await expect(feedback(page, 'status', `${reference}: Cancelled.`)).toBeFocused()
    await expect(page.getByText(/^Cancelled by lab staff · /)).toBeVisible()
    await expect(page.getByText('Reason: Booking no longer needed', { exact: true })).toBeVisible()
    await expect(staffCancel(page)).toHaveCount(0)
    expect(attempts).toEqual([{ action: 'cancel', expectedUpdatedAt: version, reason: 'Booking no longer needed' }])
})

test('staff can expire unclaimed bookings only after the Manila pickup date', async ({ page }) => {
    const { attempts, booking, day, version } = await mockCancellation(page, { staff: true, status: 'approved' })
    const refresh = page.getByRole('button', { name: 'Refresh bookings', exact: true })

    await expect(staffCancel(page)).toBeEnabled()
    await expect(expire(page)).toBeDisabled()
    await expect(page.getByText(/^Available after .+\.$/)).toBeVisible()

    booking.borrow_date = day(1)
    await refresh.click()
    await expect(staffCancel(page)).toBeEnabled()
    await expect(expire(page)).toBeDisabled()
    await expect(page.getByText(/^Available after .+\.$/)).toBeVisible()
    expect(attempts).toHaveLength(0)

    booking.borrow_date = day(-1)
    await refresh.click()
    await expect(expire(page)).toBeEnabled()
    await staffReason(page).fill('Pickup date passed')
    await expire(page).click()

    await expect(feedback(page, 'status', `${reference}: Expired, reservation released.`)).toBeFocused()
    await expect(page.getByText(/^Expired — not picked up · /)).toBeVisible()
    expect(attempts).toEqual([{ action: 'expire', expectedUpdatedAt: version, reason: 'Pickup date passed' }])
})

test('a staff cancellation conflict keeps the reason and requires a refresh before another decision', async ({ page }) => {
    const { attempts } = await mockCancellation(page, {
        staff: true, status: 'ready',
        onPost: (route) => route.fulfill({
            status: 409, json: { error: { code: 'BOOKING_CONFLICT', message: conflictMessage } },
        }),
    })

    await staffReason(page).fill('Pickup cancelled')
    await staffCancel(page).click()

    await expect(feedback(page, 'alert', conflictMessage)).toBeFocused()
    await expect(feedback(page, 'alert', 'Refresh bookings before submitting another decision.')).toBeVisible()
    await expect(staffReason(page)).toHaveValue('Pickup cancelled')
    await expect(staffCancel(page)).toBeDisabled()
    await expect(expire(page)).toBeDisabled()
    expect(attempts).toHaveLength(1)
})
