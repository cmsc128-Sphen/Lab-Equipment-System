import { test as base, expect } from '@playwright/test'

export { expect }

export const test = base.extend({
    page: async ({ page }, use) => {
        const errors = []

        page.on('pageerror', (error) => errors.push(error.message))

        // Never allow the regression suite to call Supabase, Gmail or another external service.
        await page.route('**/*', async (route) => {
            const url = new URL(route.request().url())

            if (url.hostname !== '127.0.0.1') {
                throw new Error(`External request blocked: ${url.hostname}`)
            }

            if (url.pathname.startsWith('/api/')) {
                await route.fulfill({ status: 503, json: { error: { message: 'Unmocked test API request' } } })

                return
            }

            await route.continue()
        })

        await page.route('**/src/auth/supabase.js*', (route) => route.fulfill({
            contentType: 'application/javascript',
            body: `export function getSupabase() {
                return { auth: {
                    async getSession() { return {data: {session: window.__testSession}, error: null}; },
                    onAuthStateChange(callback) {
                        let active = true;
                        queueMicrotask(() => { if (active) callback('INITIAL_SESSION', window.__testSession); });
                        return {data: {subscription: {unsubscribe() { active = false; }}}};
                    },
                    async resetPasswordForEmail() { return {error: null}; },
                    async updateUser() { return {data: {user: window.__testSession?.user}, error: null}; },
                    async signOut() {
                        if (window.__testProviderSignOutFailure) return {error: {message: 'Mock sign-out failure'}};
                        window.__setTestIdentity(null);
                        return {error: null};
                    },
                }};
            }`,
        }))

        await use(page)

        expect(errors).toEqual([])
    },
})

export async function signInAs(page, identity = 'student') {
    await page.goto('/login')

    await page.evaluate((value) => window.__setTestIdentity(value), identity)
}

export function inventoryItem(overrides = {}) {
    return {
        id: '94e56ef0-b7f3-4d95-b7f0-02230ad8d8fc', code: 'TEST-BEAKER', name: 'Test beaker', nameLower: 'test beaker',
        type: 'equipment', categoryId: 'glassware', categoryName: 'Glassware', unit: 'pcs', quantityScale: 100,
        stock: { total: 600, available: 600, reserved: 0, checkedOut: 0, unusable: 0 },
        lowStockThreshold: 500, returnPolicy: 'reusable', isActive: true,
        updatedAt: '2026-11-30T00:00:00Z', ...overrides,
    }
}

export async function mockInventory(page, items = [inventoryItem()]) {
    await page.route('**/api/admin/inventory/*/audit*', (route) => route.fulfill({
        json: { entries: [], total: 0, page: 1, limit: 20, truncated: false },
    }))

    await page.route('**/api/items*', (route) => route.fulfill({
        json: { items, total: items.length, page: 1, limit: 200, truncated: false },
    }))

    await page.route('**/api/admin/inventory?*', (route) => route.fulfill({
        json: { items, total: items.length, page: 1, limit: 200, truncated: false },
    }))
}
