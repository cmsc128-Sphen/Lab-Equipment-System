# Project checks

Run checks from the repository root. Node.js 22.12 or newer is required.

```bash
npm ci
npm ci --prefix client
npm ci --prefix server
npx playwright install chromium
npm run check
```

On Windows, use `npm.cmd` or `npx.cmd` if PowerShell blocks the `.ps1` launchers.
For an already installed Edge browser, PowerShell can use
`$env:PLAYWRIGHT_CHANNEL = 'msedge'` before running the browser checks. CI always
installs Playwright Chromium; no developer-specific runtime paths are needed.

## Commands

| Command | Coverage |
| --- | --- |
| `npm test` | Client helper/service tests, Express API tests, and isolated database contracts |
| `npm run test:client` | Discovers every `client/src/**/*.test.js` file; also available as `npm test` inside `client/` |
| `npm run test:server` | Backend permissions, booking decisions, stock, mocked email delivery, and local HTTP/Vite proxy recovery |
| `npm run test:db` | Creates an in-memory Postgres database, applies the foundation and every migration, and discovers and runs the SQL contract files |
| `npm run test:concurrency` | Uses disposable Docker PostgreSQL 17 and separate sessions for quota, staff handover/replay, condition and pickup/cancellation races |
| `npm run test:browser` | Runs React pages and routing in a real browser with controlled Auth/API responses |
| `npm run check` | Runs all tests, frontend lint, production build, and browser checks; stops at the first failed stage |

These checks do not need `.env` files, a Supabase project, an SMTP password, Docker,
or a hosted backend. The proxy regression starts its own local upstream and Vite
listeners and requires the client dependencies installed above. Do not configure
real credentials for CI. Browser traffic to
external hosts is blocked, and the test server has no API proxy. Database fixtures
exist only in the disposable in-memory database. Email tests use mocked transports.

The separate concurrency command requires a running Docker engine. It creates
one PostgreSQL container with no host ports or container network, applies the
same migrations and removes the container afterward. Its local Auth schema is a
test stand-in; it does not send mail or access hosted Supabase. The CI workflow
runs it after the ordinary checks. See [S4-08/S4-09 verification](s4-08-09-implementation.md).

The return races use `record_booking_return` directly as staff. They check one
physical receipt under competing staff saves, same-key partial-return replay,
later handover, damage repair versus disposal, and found return versus admin
loss. Either guarded found/loss outcome can win; the resulting balances must
match that winner. Student submission grants stay revoked and student handover
calls are explicitly denied. Do not restore the retired student report RPC to
make this suite pass. No return-request alert should be emitted.

## Browser coverage

- Student/staff route separation and staff inventory aliases.
- Invalid reset callbacks, refresh, and visible sign-out retry failures.
- Item creation while categories load, hundredth scaling, and saved thresholds.
- Staff sorting preserves allocation edits and does not bypass conflict recovery.
- Booking response loss, reload, reviewed-status confirmation, and expired-session
  sign-in recovery with visible failure feedback.
- Stock response loss, reload, persistent operation IDs, and clearing a confirmed draft.
- Receipt links through login, approval versus readiness, expired sessions, and account changes.

The browser harness renders the real `AppRoutes` and pages under StrictMode.
It supplies a controlled AuthContext and Supabase client; it does not verify
AuthProvider's full lifecycle or real Supabase email-link processing. API tests
exercise the actual Express routers separately. Database tests execute real SQL
against PGlite with a minimal replacement for Supabase's managed Auth tables.
This is layered regression coverage, not a live end-to-end deployment test.

## Adding a regression

Add helper/service tests beside the relevant client module and API tests under
`server/test/`. Add database assertions under `database/tests/`; files are
discovered automatically and should end with rollback. Add page interactions as
`tests/browser/*.spec.js`, using the shared fixture to block external traffic.
Prefer a concrete user outcome over assertions about internal helper calls.

When changing schema, add a migration. The database suite applies migrations in
filename order after the three legacy foundation scripts. It then tests the final
schema. Its minimal Auth model does not test real JWT validation, SMTP delivery,
hosted configuration, or concurrent database transactions.

CI runs the same `npm run check` for pull requests and pushes to `main` and
`main2`. On failure it uploads browser traces/screenshots for seven days. Open a
trace with `npx playwright show-trace <trace.zip>`. The workflow must be pushed
before GitHub can run it; branch-protection settings are configured separately.

The current review and remaining limitations are recorded in
[main2-review.md](main2-review.md). Passing checks do not imply those open issues
or unfinished checkout/return workflows are implemented.

## Investigation and worker coverage

S4-30 adds `missingEquipment.test.js`, `server/test/missing.test.js` and
`database/tests/missing-equipment.sql`, with page scenarios in
`staff-history.spec.js`. They cover authorized incident history, explicit flags,
admin-only loss, exact saved-operation replay, stale/over-quantity guards, stock
balances, found resolution and owner/staff views. The existing PostgreSQL
concurrency command covers found-return versus loss races.

S4-35 adds worker batch/shutdown scenarios to `notifications.test.js` and
`server/test/shutdown.test.js`. The one-shot CLI is tested only with sending
disabled or invalid configuration. These checks never dispatch live mail.
Actual `npm --prefix server run email:dispatch` with enabled credentials is an
operational send command, not an automated test. See
[notification-dispatch.md](notification-dispatch.md) for production acceptance.

Hosting checks now also run in `npm run check`: proxy/preflight unit tests and
`npm run check:hosting-runtime`, which starts real local workerd plus a mock API,
verifies SPA links and unchanged authenticated writes, then cleans up. Gmail API
and local sender-authorization tests use fake Google responses and cover scoped
consent/state/PKCE, sender matching, refresh-token persistence, explicit quota
rejections and uncertain sends. They never send real email. See
[hosting.md](hosting.md) for the separate live authorization/verification steps.
