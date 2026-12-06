# Lab-Equipment-System

## Authors

- Lunele Iven Moscoso
- John Dave Valentin
- Ethan Sean Gapulan
- Marc Raven Sian

## Figma Design

[Project design](https://www.figma.com/design/ZDwpMP3tRk4zyvx14o6V6f/142-Lab-Final-Project?node-id=15-22)

## Current status

The current build connects verified account access, password recovery, student inventory and booking submission, My requests and receipts, staff booking decisions and pickup readiness, inventory creation, and guarded stock adjustments to Supabase. Gmail notifications use a durable outbox and duty-based staff assignment.

Student and staff routes are protected through stored roles, API checks and database rules. Public registration provisions student profiles after email verification; verified ID conflicts use the [registration recovery flow](docs/registration-recovery.md). Stock adjustments preserve operation IDs through retries; item creation and initial-stock audit records are saved atomically. Inventory responses include saved low-stock thresholds and return policies.

Staff Returns and Records connect physical handover inspections, partial returns and separate chemical reconciliation. Cancellation and expiry release reserved stock, with manual staff expiry after the pickup date. [Missing-equipment investigations](docs/missing-equipment.md) add explicit staff flags, administrator-only loss resolution and owner/staff history; their new read migration still needs deployment. Images and the availability calendar remain deferred.

The [staff inventory UI update](docs/staff-inventory-ui.md) adds the Figma details/edit/review modal journey, rationing, retire/reactivate, incident-based repair/disposal and readable audit history. Staff records add condition filters and admin chemical corrections with revision history. Student Home totals now count outstanding reusable pieces. These changes are local on `feat/inventory-redesign` pending integration and hosted acceptance.

The [Gmail dispatcher](docs/notification-dispatch.md) uses the Gmail HTTPS API with Google OAuth, bounded polling and graceful shutdown. [Local and hosted setup](docs/hosting.md) covers the Cloudflare frontend, Railway backend and sender authorization. Final web deployment and real delivery/restart acceptance remain open.

Local setup requires both client and server environment files and both development servers. Automated checks run without live credentials; see [docs/testing.md](docs/testing.md). Passing checks do not establish delivery to a real mailbox or a completed pickup-and-return workflow.

## Known issues and fixes to track

These findings describe the current checkout. An addressed code path still needs its regression checks; this list does not mean the remaining issues have been fixed.

| ID | Priority / status | Issue and required work |
| --- | --- | --- |
| REG-01 | Migration applied — live Auth acceptance pending | Final university IDs are now claimed after verification. Private pending identities and verified own-account recovery prevent abandoned signups from holding an ID; legacy profile references and activation are preserved. The migration was applied on 2026-12-02; hosted SQL checks passed. Real Auth confirmation and inbox acceptance remain in the [S4-01 acceptance steps](docs/registration-recovery.md). |
| BOOK-01 | High — open | The cart survives in local storage, but the form and submission key are in session storage. A successful submission with a lost response can be submitted again under a new key after the tab closes. Persist the account-specific draft, form and key together until the outcome is confirmed, reconciled or explicitly discarded. Define logout handling without exposing one account's draft to another. See [draft persistence](client/src/student/booking/StudentBookingRoute.jsx) and [cart storage](client/src/student/inventoryCart.js). |
| BOOK-02 / S4-05 | Recovery covered; original reset cause open | Deliberate same-key retries confirm the original reference and actual reviewed status. Local HTTP/Vite failure injection covers connection reset and backend downtime; browser checks cover reopening, malformed responses and expired-session feedback. Correlated diagnostics and investigation limits are in [booking submission recovery](docs/booking-submit-reset.md). |
| BOOK-03 | Medium — open | Draft reconciliation runs only when `inventory.length` is positive. A successful refresh returning no items leaves stale selections and stock-refresh feedback behind. Track whether inventory has loaded separately from whether it contains items, then reconcile successful empty results too. See [inventory refresh](client/src/student/booking/BookingPage.jsx). |
| QUEUE-01 | Addressed — API and browser regressions pass | Staff queue filtering, search, date sorting and pagination run through bounded server pages. Details load separately. Sorting preserves unsaved edits and cannot bypass required conflict refreshes. |
| BOOK-04 | Medium — open | The form calculates today using the device timezone, while the database uses Asia/Manila. Around midnight, their date validation can disagree. Use Asia/Manila consistently and test devices in other timezones. See [client date validation](client/src/student/booking/booking.js). |

## Earlier sprint proposal (historical)

This proposal predates the merged Sprint 4 work. Use Current status and the review document for implemented behavior; keep this section as planning history.

The next sprint prioritizes registration safety and reliable booking submission before expanding stock-changing workflows. The goal is that a verified student can submit once, recover an uncertain submission after reopening the browser, and view the saved request and its current status. Staff should be able to browse the Pending queue without loading every request at once.

The assignments below are suggested work areas for four members; named ownership can be agreed during sprint planning.

| Work area | Suggested owner | Acceptance criteria |
| --- | --- | --- |
| Registration and submission abuse controls | Member 1 | Resolve REG-01 without adding staff approval to ordinary registration. Unverified signups cannot indefinitely reserve university IDs; verification, duplicate claims and abandoned-signup recovery have database tests. Define and enforce submission quotas that also cover direct Supabase RPC calls, not only Express requests. |
| Durable booking drafts and validation | Member 2 | Resolve BOOK-01, BOOK-03 and BOOK-04. An unchanged uncertain submission retains its key after a tab closes and resolves to the original request; successful empty inventory refreshes remove stale items; date validation agrees with Asia/Manila. Verify BOOK-02 with reviewed replay statuses. |
| Student records and scalable Pending queue | Member 3 | Add My requests and request details using the existing ownership-scoped APIs. Students see only their records and their actual saved statuses after refresh. Resolve QUEUE-01 with server-side search/pagination and bounded detail loading, while preserving the approved design. |
| Browser integration tests and team checks | Member 4 | Add a client `test` script and CI for backend tests, frontend tests, lint and production build. Add browser scenarios for registration rejection, account switching, expired sessions, lost responses, tab reopening, empty inventory and staff queue access. Include full admin-review scenarios when decision actions are enabled. Coordinate integration fixes with the feature owners. |

Suggested schedule:

1. Day 1: agree on registration recovery, draft persistence, API contracts, quota rules and acceptance criteria.
2. Days 2–4: implement the assigned work and its focused regression checks.
3. Day 5: connect the changes and run the student-to-staff Pending-queue demonstration.
4. Days 6–7: fix integration failures, run browser checks and prepare the sprint demo.

The sprint is complete when another member can set up both environment files, register and verify a UP account, submit a booking, recover the same submission after a lost response and tab reopening, and see that request in both the student's records and the staff Pending queue. Automated checks must run consistently, and no test may leave persistent records or stock changes behind. Live confirmation email delivery must be checked separately with a real UP mailbox.

## Earlier workflow proposal (historical)

The original proposal listed the sequence below. Step 1 is now connected; the remaining lifecycle work still needs implementation.

1. Connect guarded approval/disapproval, allocation editing and pickup readiness, with stale-data and stock checks.
2. Cancellation and expiry release reserved stock exactly once. Staff expire unclaimed bookings manually after the pickup date. Checkout remains unfinished.
3. Record physical pickup/checkout, moving reserved quantities to checked-out stock and recording the actor and ledger movement atomically.
4. Add return inspection and reconciliation. Start with complete, undamaged returns of reusable equipment; partial, damaged, missing and consumable cases need explicit stock and outstanding-balance rules before those cases are enabled.

Each stock-changing operation needs role and ownership checks, allowed status transitions, concurrent-request protection and safe repeated submissions. Refreshing either page must show the saved state. A request must not be marked closed while returnable items remain outstanding. Staff approval now reserves stock, so release, checkout and return paths are necessary before operational use.

Stock adjustments, new-item creation, booking notification emails and browser/CI checks are now connected. Remaining inventory lifecycle and account-management screens, submission quotas and image uploads are separate work.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React, Vite, React Router |
| Backend | Node.js, Express |
| Database | Supabase |

## Requirements

- Git
- Node.js 22.12+ and npm

For deployment and a production-style local preview, follow
[docs/hosting.md](docs/hosting.md). From the root, `npm run dev:server` and
`npm run dev:client` start the existing local workflow in two terminals;
`npm run preview:web` checks the built frontend in Cloudflare's local runtime.

## Run the frontend

From `client/`, install dependencies and copy `.env.example` to `.env`. Configure `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` for login. Student and staff inventory and booking use the authenticated backend. Mock inventory switches and fake inventory saves have been removed.

```bash
npm install
npm run dev
```

Open `http://localhost:5173` and register at `/register` or sign in at `/login` with a verified, active account. Run the backend too: Vite proxies `/api` requests to `http://localhost:3000`. The reference-only mock identities in the database have sign-in disabled.

## Run the backend

From `server/`:

```bash
npm install
npm run dev
```

Use `npm start` to run without watch mode. Optional settings in `server/.env` can be copied from `server/.env.example`:

```dotenv
PORT=3000
CLIENT_ORIGINS=http://localhost:5173
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_your_key
```

The server can start without Supabase settings, but the Supabase check requires the project URL and publishable key in `server/.env`. Open `http://localhost:3000/api/health/supabase` to check the connection. A successful response is:

```json
{ "status": "ok", "supabase": "reachable", "database": "not_checked" }
```

This health endpoint reads public Auth settings to confirm API reachability and key acceptance. It does not verify table queries or permissions.

## Inventory data

`GET /api/items?page=1&limit=200` requires a Supabase Bearer access token. The existing authentication middleware verifies it and supplies a user-scoped client, so catalogue reads respect RLS. The endpoint reads active items in active categories, ordered by `name_lower` and UUID, and returns `{ items, total, page, limit, truncated }`. The limit is at most 200 per page; `truncated` indicates that more pages remain.

Both screens use `client/src/data/items.js`. It loads every catalogue page before displaying results, so local search, category filters and pagination cover the complete result set. Incomplete, changing, malformed or oversized catalogues produce an explicit error rather than silently displaying partial search results. The initial client-side catalogue limit is 5,000 items; a larger catalogue needs server-side search/filtering. Page-unmount cancellation and request timeouts stop stale loads.

The unsaved booking cart is stored in browser local storage under a key scoped to the authenticated profile ID. Inventory and booking use the same account-specific cart. Sign-out removes that user's cart and the legacy unscoped cart key; the legacy cart is never read or migrated because its owner cannot be established safely.

## Admin booking review

Sign in with an active, verified `admin` or `lab_aid` account and open `/inventory/admin` (`/admin/bookings` redirects there). Student registrations remain students and cannot access this page or its APIs. The disabled mock identities are reference records, not login accounts.

- `GET /api/admin/bookings?page=1&limit=20` returns a bounded header page. Status filtering, search and date sorting run on the server. `GET /api/admin/bookings/:id` loads the selected request and its items separately.
- `POST /api/admin/bookings/:id/decision` saves approval, disapproval or readiness through the guarded database function. Approval validates allocations and reserves stock atomically; stale versions require refresh.

The connected review migration extends [database/admin-bookings.sql](database/admin-bookings.sql) with notification events. The queue uses the authenticated user's Supabase session and does not use a service key. The separate Gmail worker uses a server-only secret for outbox processing.

## Student booking submission

Sign in with an active, verified student account and open `/student/booking`. The draft starts from the inventory page's booking cart.

- `POST /api/bookings` accepts `submissionKey` (UUID, generated once per draft), `subject`, `purpose`, `borrowDate`, `returnDate` and `items` of `{ inventoryId, quantity }`, with quantities in integer hundredths. Staff accounts receive 403.
- The `submit_booking` database function saves the request header and its lines in one transaction. The owner, borrower snapshot and Pending status come from the signed-in profile; the client cannot set them.
- It rechecks the subject and purpose, dates (Asia/Manila calendar day, no past borrowing date, return on or after borrowing), active items and categories, whole `pcs` quantities, duplicates and current available stock. Any failure saves nothing.
- Pending requests do not reserve stock. Staff approval rechecks and reserves allocated stock through the connected database function.
- Repeating a submission key returns the request already saved with that key (HTTP 200) instead of saving a second one. A new save returns 201 with `{ id, reference, status: 'Pending', createdAt }`.

[database/student-bookings.sql](database/student-bookings.sql) is additive and is already applied to the connected project. When initializing another project, apply it after the baseline and `admin-bookings.sql`, in the Supabase SQL editor. [database/tests/student-bookings.sql](database/tests/student-bookings.sql) checks permissions, each rejection, no partial saves, the saved header and lines, unchanged stock and key replay. It rolls back all changes and expects the `MOCK-STUDENT-001` and `MOCK-ADMIN-001` fixtures plus at least one active item in stock. Run fixture-dependent SQL checks only against the isolated test database; those accounts and stocked fixtures have been removed from hosted Supabase.

## Database foundation

[database/schema.sql](database/schema.sql) is the baseline definition already applied to the hosted project. Use it to inspect the design or initialize a new, empty project; do not rerun it against the existing project. It contains no sample records.

| Table | Purpose |
| --- | --- |
| profiles | Auth-linked identity, student/staff role, activation and duty status |
| categories | Inventory classifications with stable slug IDs |
| items | Equipment, chemicals and disposables, including stock buckets |
| requests | Borrower snapshots, borrowing dates, status and staff review fields |
| request_items | Item snapshots and requested/approved quantities per request |
| stock_movements | Append-only inventory audit records |


The current [staff-recorded return flow](docs/staff-recorded-returns.md) lets
students physically hand equipment to staff, who select the borrowed booking,
inspect good/damaged quantities, preview and save. No student return report is
required. The staff handover migration is applied to hosted Supabase; old student
return submission access is retired. Partial balances remain outstanding, and
chemical usage/disposal is confirmed separately. Staff Returns/Records and
student history are connected; production acceptance is tracked separately from automated checks.

The S4-09 [pickup/return foundation](docs/pickup-return-contracts.md) adds an
additive migration for physical pickup, return reports, fulfillment balances and
inspection structure. The foundation and follow-up S4-08/S4-09 migrations are
deployed to hosted Supabase. Guarded inspection and stock reconciliation are
implemented; remaining feature-page integration belongs to the respective cards.

## Checks

S4-08/S4-09 shared backend work includes configurable database
submission quotas, guarded pickup/inspection, condition and loss resolutions,
chemical accounting, rationing, and matching write adapters. These migrations
were deployed on 2026-12-03, with hosted SQL regressions and permission checks
passing. See [implementation, deployment order and
feature-owner handoff](docs/s4-08-09-implementation.md). Frontend lifecycle pages and queue/detail reads
remain with their feature cards.

Backend contributions follow the [module structure](docs/backend-structure.md)
and [mutation contracts](docs/mutation-contracts.md). Existing routes and RPCs
keep their compatibility contracts when internal files are reorganized.

From the repository root:

```bash
npm ci
npm ci --prefix client
npm ci --prefix server
npx playwright install chromium
npm run check
```

The unified command runs client and server tests, isolated database contracts, lint, a production build, and browser regressions. No real credentials or hosted database are needed. Focused commands, coverage, failure diagnostics, and instructions for adding tests are in [docs/testing.md](docs/testing.md).

The GitHub workflow runs the same checks for pull requests and pushes to `main` and `main2`. It has not run remotely until these changes are committed and pushed.


## Hosted catalog cleanup (2026-12-02)

Five pending migrations were applied in dependency order: pickup/returns,
pending booking edits, cancellation, cancellation notification suppression, and
verified registration claims. Hosted migration versions match the repository.
See [registration recovery](docs/registration-recovery.md) for verification limits.

The one-time hosted cleanup removed 13 mock/test inventory entries, six demo
categories, 12 test bookings using those items, and their stock/outbox history.
Five explicitly marked mock Auth accounts and profiles were removed. Four real
Auth accounts were preserved, including one unverified account without a profile;
the three real application profiles were unchanged. Existing request numbering
was preserved. Append-only database guards remain enabled.

The catalog now contains five reusable equipment entries in Glassware: Beaker,
250 mL; Test tube; Burette, 50 mL; Erlenmeyer flask, 250 mL; and Graduated cylinder,
100 mL. Every stock bucket starts at zero. Enter confirmed physical counts using
staff stock adjustments before trying to book them. No location was invented.

The application has no inventory mock switch or fake inventory mutation branch.
Isolated test fixtures and the standalone booking preview remain separate from
live application routes; do not load fixtures into the hosted project.
