import { test, expect } from './fixtures.js'

async function mockRegistration(page, { recovery = { status: 'id_conflict', idNumber: '2026-00001' }, complete } = {}) {
    const calls = []

    await page.route('**/src/auth/supabase.js*', (route) => route.fulfill({
        contentType: 'application/javascript',
        body: `export function getSupabase() {
            return {
                rpc(name, args) { return { async abortSignal(signal) {
                    const response = await fetch('/api/test-registration/' + name, {
                        method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(args || {}), signal,
                    });
                    const result = await response.json();
                    if (name === 'complete_registration' && result.data?.status === 'complete') window.__testRegistrationComplete = true;
                    return result;
                }}; },
                auth: {
                    async getSession() { return {data:{session:window.__testSession},error:null}; },
                    async resend(body) {
                        const response = await fetch('/api/test-registration/resend', {method:'POST', body:JSON.stringify(body)});
                        return response.json();
                    },
                },
            };
        }`,
    }))

    await page.route('**/api/test-registration/*', async (route) => {
        const method = new URL(route.request().url()).pathname.split('/').pop()
        const body = route.request().postDataJSON()

        calls.push({ method, body })

        const data = method === 'registration_recovery' ? recovery
            : method === 'complete_registration' ? await complete?.(body) ?? { status: 'complete' } : null

        await route.fulfill({ json: { data, error: null } })
    })

    return calls
}

async function loginPending(page) {
    await page.goto('/login')

    await page.getByLabel('Email', { exact: true }).fill('pending@up.edu.ph')

    await page.getByLabel('Password', { exact: true }).fill('test-password')

    await page.getByRole('button', { name: 'Log in', exact: true }).click()
}

test('a verified ID conflict can be corrected before entering the student application', async ({ page }) => {
    const calls = await mockRegistration(page, {
        complete: ({ p_id_number }) => ({ status: p_id_number === '2026-00001' ? 'id_conflict' : 'complete' }),
    })

    await loginPending(page)

    await expect(page.getByRole('heading', { name: 'Finish your registration' })).toBeVisible()

    await expect(page.getByLabel('University ID number')).toHaveValue('2026-00001')

    await page.getByRole('button', { name: 'Save university ID' }).click()

    await expect(page.getByRole('alert').filter({ hasText: 'That ID number is already registered.' })).toBeFocused()

    await expect(page).toHaveURL(/\/login$/)

    await page.getByLabel('University ID number').fill('2026-00002')

    await page.getByRole('button', { name: 'Save university ID' }).click()

    await expect(page).toHaveURL(/\/student\/home$/)

    expect(calls.filter(({ method }) => method === 'complete_registration').map(({ body }) => body))
        .toEqual([{ p_id_number: '2026-00001' }, { p_id_number: '2026-00002' }])
})

test('switching accounts removes the previous registration correction form and unsaved identity', async ({ page }) => {
    const calls = await mockRegistration(page)

    await loginPending(page)

    await page.getByLabel('University ID number').fill('PRIVATE-UNSAVED-ID')

    await page.getByRole('button', { name: 'Use another account' }).click()

    await expect(page.getByLabel('Email', { exact: true })).toBeVisible()

    await expect(page.getByLabel('University ID number')).toHaveCount(0)

    expect(calls.some(({ method }) => method === 'complete_registration')).toBe(false)
})

test('an inactive account without a pending claim keeps normal account recovery instead of self-provisioning', async ({ page }) => {
    const calls = await mockRegistration(page, { recovery: null })

    await loginPending(page)

    await expect(page.getByRole('button', { name: 'Retry account check' })).toBeVisible()

    await expect(page.getByRole('button', { name: 'Save university ID' })).toHaveCount(0)

    expect(calls.some(({ method }) => method === 'complete_registration')).toBe(false)
})

test('an expired confirmation offers a fresh signup confirmation without requiring a password', async ({ page }) => {
    const calls = await mockRegistration(page)

    await page.goto('/login?error=access_denied&error_code=otp_expired&error_description=private-provider-detail')

    await expect(page.getByRole('alert').filter({ hasText: 'This confirmation link is invalid or expired.' })).toBeVisible()

    await expect(page.getByText('private-provider-detail')).toHaveCount(0)

    await page.getByLabel('Email', { exact: true }).fill('pending@up.edu.ph')

    await page.getByRole('button', { name: 'Resend confirmation email' }).click()

    await expect(page.getByRole('status').filter({ hasText: 'If this address has an unverified account' })).toBeVisible()

    expect(calls).toEqual([{ method: 'resend', body: {
        type: 'signup', email: 'pending@up.edu.ph', options: { emailRedirectTo: 'http://127.0.0.1:5198/login' },
    } }])
})


test('a verified deferred registration can finish without being told its ID is already taken', async ({ page }) => {
    await mockRegistration(page, { recovery: { status: 'needs_completion', idNumber: '2026-00003' } })

    await loginPending(page)

    await expect(page.getByText('Your email is verified. Confirm your university ID number to finish setting up your student profile.')).toBeVisible()

    await page.getByRole('button', { name: 'Save university ID' }).click()

    await expect(page).toHaveURL(/\/student\/home$/)
})
