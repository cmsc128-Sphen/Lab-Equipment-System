import { defineConfig } from '@playwright/test'

export default defineConfig({
    testDir: './tests/browser',
    testMatch: '**/*.spec.js',
    fullyParallel: false,
    workers: 1,
    forbidOnly: Boolean(process.env.CI),
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
    use: {
        baseURL: 'http://127.0.0.1:5198',
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        launchOptions: { channel: process.env.PLAYWRIGHT_CHANNEL || undefined },
    },
    webServer: {
        command: 'node tests/browser/server.mjs',
        url: 'http://127.0.0.1:5198',
        reuseExistingServer: false,
        timeout: 30000,
    },
})
