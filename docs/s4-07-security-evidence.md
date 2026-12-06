# S4-07 authorization verification evidence

Status: **In progress**. Local automated checks, live ordinary-JWT denial and
ownership checks, and the synthetic lifecycle-success checks listed below
pass. Browser account-switching and expired-session refresh acceptance remain
outstanding.

## Baseline and evidence rules

- Verification branch: `feat/s4-07-access-verification`.
- Source: `origin/feat/student-requests` at `1908a63a34b9b48ba9ad080ea8c0954bd2b1990b`,
  based on `main2` at `76b0229dc65cdb67c01510d3717c6a22c472b5e2`.
- Source PR: [#47](https://github.com/cmsc128-Sphen/Lab-Equipment-System/pull/47),
  open against `main2` when this evidence was prepared. This branch is not
  evidence of merge or deployment.
- Live checks used the current Supabase project `htfrbbxszvexsvvwqdmx` with
  disposable synthetic accounts and a synthetic request. No existing records,
  schema, migration, or policy were changed. No credentials, tokens, private
  records, or service-role key were recorded in this document.
- `PASS (mocked)` means the Express test injects an identity and mocks
  Supabase; it verifies HTTP guards and that denied requests do not reach the
  mocked database/RPC.
- `PASS (PGlite)` means SQL ran against the disposable local PostgreSQL test
  database using simulated JWT claims and the `authenticated` database role.
  It exercises SQL/RLS/RPC logic, but does not validate a real JWT or hosted
  Supabase configuration.
- `PASS (browser fixture)` means the browser test uses controlled auth/API
  responses; it is not real-session evidence.
- `PASS (live JWT)` means the request used a real Supabase-issued access token
  for a disposable synthetic account. Live results below are limited to the
  exact endpoints and RPCs listed; they do not imply unlisted behavior passed.

## Local checks run

| Check | Result | Evidence boundary |
|---|---|---|
| `npm test` | PASS: 123 client, 110 server, and 34 database checks | Client/server suites use test fixtures; database suite uses isolated PGlite |
| `npm run test:db` after the new regression | PASS: 34 database checks | Confirms the updated direct-RPC role test in `lifecycle-resolutions.sql` |
| `npm run lint` | PASS | Client lint |
| `npm run build` | PASS | Client production build |
| Edge browser suite | PASS: 52 tests | Browser suite uses controlled auth/API fixtures |

### PR #48 compatibility follow-up — 2026-12-05

The concurrency harness and its testing guide now include the staff-handover
fix from `a234626`. This preserves the branch's added chemical-correction
denial regression and keeps student return-submission permissions revoked.

- `npm run test:concurrency`: PASS, seven races in separate sessions against
  disposable, network-isolated PostgreSQL 17; the container was removed.
- `npm run test:db`: PASS, 34 checks including the lab-aide correction denial.
- `node --check scripts/test-concurrency.mjs` and `git diff --check`: PASS.

These are local results after `854a3d8`, not a new GitHub Actions run. This
follow-up did not repeat the older full client/server/browser suites or live
JWT checks, and made no hosted database, permission or application changes.

## Authorization evidence

| Endpoint or RPC | Identity used by test | Expected result | Actual local result |
|---|---|---|---|
| `GET /api/admin/records`, `/api/admin/records/:id`, `/api/admin/returns`, `/api/admin/returns/:id` | Signed out | HTTP 401; no database read | PASS (mocked), `server/test/staffHistory.test.js` |
| Same staff read routes | Student | HTTP 403; no database read | PASS (mocked), `server/test/staffHistory.test.js` |
| `GET /api/admin/bookings` and protected student/staff booking routes | Signed out | HTTP 401 | PASS (mocked), `server/test/app.test.js` |
| `GET /api/bookings/:id/activity` | Student requesting a missing booking | HTTP 404; do not read lifecycle details | PASS (mocked), `server/test/studentActivity.test.js` |
| `GET /api/bookings/activity` | Student; mocked Supabase returns a foreign request despite the owner filter | HTTP 503; fail closed and do not expose private data | PASS (mocked), `server/test/studentActivity.test.js` |
| `POST /api/admin/returns/:id/inspection`, `POST /api/admin/bookings/:id/returns`, and inventory damage resolution | Student | HTTP 403; do not call the RPC | PASS (mocked), `server/test/lifecycle.test.js` |
| `POST /api/admin/bookings/:id/loss` and `POST /api/admin/bookings/:id/chemical-usage/:usageId/corrections` | `lab_aid` | HTTP 403; do not call the RPC | PASS (mocked), `server/test/lifecycle.test.js` |
| `PATCH /api/staff/me/duty` | Student | HTTP 403; do not call the RPC | PASS (mocked), `server/test/staff.test.js` |
| Staff inventory creation and stock adjustment routes | Student | HTTP 403; do not call the RPC | PASS (mocked), `server/test/adminInventory.test.js` |
| `public.review_booking(...)` | Student JWT claim; function invoked directly in isolated PGlite | `BOOKING_FORBIDDEN` | PASS (PGlite), `database/tests/admin-bookings.sql`; this assertion does not itself switch to the `authenticated` DB role |
| `public.checkout_booking(...)` | Student JWT claim; function invoked directly in isolated PGlite | `LIFECYCLE_FORBIDDEN`; no stock issued | PASS (PGlite), `database/tests/lifecycle-foundation.sql` |
| `public.record_booking_return(...)` | Student with `authenticated` DB role | `LIFECYCLE_FORBIDDEN`; no student-recorded physical return | PASS (PGlite), `database/tests/staff-handovers.sql` |
| `public.resolve_missing_equipment_loss(...)` | `lab_aid` with `authenticated` DB role | `LIFECYCLE_FORBIDDEN`; no loss write-off | PASS (PGlite), `database/tests/lifecycle-resolutions.sql` |
| `public.correct_chemical_usage(...)` | `lab_aid` with `authenticated` DB role | `LIFECYCLE_FORBIDDEN`; no correction revision | PASS (PGlite), `database/tests/lifecycle-resolutions.sql`; explicit regression added in this branch |
| `public.set_staff_duty(true)` | Student, inactive staff, or unverified staff with `authenticated` DB role | `DUTY_FORBIDDEN`; no unauthorized duty change | PASS (PGlite), `database/tests/staff-duty.sql` |
| `public.adjust_inventory_stock(...)` | Student or unverified staff with `authenticated` DB role | `STOCK_FORBIDDEN`; no stock adjustment | PASS (PGlite), `database/tests/inventory-adjustments.sql` |
| Foreign lifecycle table reads | Foreign student with `authenticated` DB role | RLS returns no foreign rows | PASS (PGlite), `database/tests/lifecycle-foundation.sql` and `database/tests/lifecycle-resolutions.sql` |

## Live ordinary-JWT checks — 2026-12-04

The configured project reference matched the user's supplied dashboard URL.
Disposable student, admin, lab-aide, and disabled-staff accounts were created
with synthetic `@up.edu.ph` addresses, confirmed without sending email, and
authenticated through Supabase password sign-in. Their generated credentials
were kept in process memory only.

| Endpoint or RPC | Identity | Expected | Actual |
|---|---|---|---|
| `GET /api/admin/records` | Signed out | HTTP 401 | PASS (live JWT) |
| `GET /api/admin/records` | Student A | HTTP 403, no staff read | PASS (live JWT) |
| `GET /api/admin/records` | Disabled lab aide | HTTP 403, no staff read | PASS (live JWT) |
| `POST /api/admin/bookings/{random-id}/loss` | Active lab aide | HTTP 403 | PASS (live JWT) |
| `POST /api/admin/bookings/{random-id}/chemical-usage/{random-id}/corrections` | Active lab aide | HTTP 403 | PASS (live JWT) |
| `GET /api/auth/me` | Student A, Student B, admin, active lab aide | HTTP 200 and matching disposable profile role | PASS (live JWT) |
| `GET /api/auth/me` | Disabled lab aide | HTTP 403 | PASS (live JWT) |
| Direct `profiles` select for Student B's disposable profile | Student A | RLS returns zero rows | PASS (live JWT) |
| Direct `requests` select for Student B's disposable request | Student A | RLS returns zero rows | PASS (live JWT) |
| `GET /api/bookings/{Student-B-request-id}/activity` | Student A | HTTP 404; no foreign details | PASS (live JWT) |
| `PUT /api/bookings/{Student-B-request-id}` | Student A | HTTP 404; no edit | PASS (live JWT) |
| Direct `revise_booking(...)` | Student A editing Student B's disposable request | `BOOKING_NOT_FOUND`; no edit | PASS (live JWT) |
| Direct `record_booking_return(...)` | Student | `LIFECYCLE_FORBIDDEN` | PASS (live JWT) |
| Direct `review_booking(...)` | Student | `BOOKING_FORBIDDEN` | PASS (live JWT) |
| Direct `set_staff_duty(true)` | Student and disabled lab aide | `DUTY_FORBIDDEN`; no duty change | PASS (live JWT) |
| Direct `adjust_inventory_stock(...)` | Student and disabled lab aide | `STOCK_FORBIDDEN`; no stock change | PASS (live JWT) |
| Direct `resolve_missing_equipment_loss(...)` | Active lab aide | `LIFECYCLE_FORBIDDEN` | PASS (live JWT) |
| Direct `correct_chemical_usage(...)` | Active lab aide | `LIFECYCLE_FORBIDDEN` | PASS (live JWT) |

Cleanup completed for this initial denial-only run: every disposable Auth
account was removed, with its profile deleted first to satisfy the project's
foreign-key relationship. The single synthetic Student B request was deleted
before removing its owner profile. No business lifecycle mutation or existing
inventory adjustment was attempted in that run.

These live checks verify only the listed routes, profiles/requests RLS, and
denied RPC paths. The subsequent synthetic success run is documented below.
Neither run proves deployed frontend session handling.

## Successful lifecycle and future-read checks — 2026-12-04

The user explicitly approved disposable synthetic data in the current Supabase
project and accepted clearly labeled audit records remaining where the database
does not grant deletion. Test marker: `S4-07-E0269DAFA0`. Four requests, two
test items, two test categories, and four inactive synthetic profiles remain
for audit traceability. The test items and categories are inactive; profiles
are inactive and off duty. Existing users, requests, categories, items, schema,
and migrations were not changed.

The four test requests and request lines were created as synthetic `ready`
fixtures, then all lifecycle actions below used ordinary Supabase-issued JWTs
through the application routes. This verifies lifecycle operations, not the
separate student submission or admin approval/ready workflow. No booking
notification events were created, and no notification was sent.

| Endpoint or read | Identity | Expected | Actual |
|---|---|---|---|
| `POST /api/admin/bookings/{id}/pickup` for four marked requests | Active lab aide | HTTP 200 and guarded checkout | PASS (live JWT), all four |
| `POST /api/admin/bookings/{id}/returns` for good and damaged handovers | Active lab aide | HTTP 200; staff handover is inspected and recorded with the staff actor | PASS (live JWT), two records; both retained with `source=staff_handover` |
| `POST /api/admin/inventory/{itemId}/damage/{incidentId}/resolve` | Active lab aide | HTTP 200; repair only the marked damaged quantity | PASS (live JWT); 100 repaired, 0 unresolved |
| `POST /api/admin/bookings/{id}/missing` | Active lab aide | HTTP 200; flag only the marked missing quantity | PASS (live JWT) |
| `POST /api/admin/bookings/{id}/loss` | Admin | HTTP 200; settle only the marked missing quantity as loss | PASS (live JWT); 100 written off, 0 unresolved; request closed |
| `POST /api/admin/bookings/{id}/chemical-usage` | Active lab aide | HTTP 200; record usage for the marked chemical request | PASS (live JWT); request closed |
| `POST /api/admin/bookings/{id}/chemical-usage/{usageId}/corrections` | Admin | HTTP 200; preserve original and append a correction revision | PASS (live JWT); 2 revisions; active revision is used 600 / discarded 400 |
| Synthetic equipment stock after good return, damage repair, and loss | Admin read scoped to the marked item | Total 200, available 200, reserved 0, checked out 0, unusable 0 | PASS (live JWT); marked item then deactivated |
| Damage and missing audit rows | Lab aide/admin JWT, scoped to marked item/request | Damage 100 repaired; missing 100 written off; each resolution has one matching audit row | PASS (live JWT) |
| `GET /api/bookings/{Student-B-request-id}/activity` | Student B | HTTP 200 and only the owner's marked request | PASS (live JWT) |
| Same activity route targeting Student B's request | Student A | HTTP 404; no foreign details | PASS (live JWT) |
| Direct Supabase reads of Student B's return, damage, missing, and chemical-usage rows | Student A JWT | RLS returns zero rows | PASS (live JWT), all four tables |
| `GET /api/admin/records/{marked-request-id}` | Admin | HTTP 200 and matching currently implemented activity projection | PASS (live JWT); does not establish complete missing-resolution, damage-resolution or chemical-correction timelines |
| Notification events for the four marked requests | Admin JWT | No event or delivery caused by these lifecycle tests | PASS (live JWT); zero booking notification events |

No live business writes were made to existing inventory or user records.

The records endpoint projects the implemented booking/checkout/inspection
activity, cumulative fulfillment balances and active chemical usage. Its HTTP
success does not prove that all resolution events or historical revisions are
included in the UI or timeline. Detailed missing/damage resolution and chemical
correction histories remain S4-33 integration work.

Service-role access could not read the protected damage-incident table; the
incident was retrieved with an ordinary active lab-aide JWT, consistent with
the table's grants and RLS. The synthetic lifecycle audit trail was retained
and is identifiable by the test marker above; it contains no credentials or
real student data.

## Remaining live acceptance

Do not use production or real student records for additional mutation tests.

| Endpoint or RPC | Identity to use | Expected result | Actual result |
|---|---|---|---|
| `GET /api/admin/returns` | Signed out | HTTP 401; no return data | NOT RUN |
| Browser account switching and expired-session refresh | Student A then Student B; expired Student A token | Previous account's cached data is removed; expired token cannot continue to read or mutate | NOT RUN |
| Booking detail and return/history reads across ownership | Student A targeting Student B's test booking and lifecycle records | No foreign booking, return, or staff-history data is exposed | PARTIAL: activity endpoint and four lifecycle-table RLS reads passed; dedicated return-detail route not run |
| Successful handover, damage repair, missing/loss, and chemical-usage correction | Active lab aide/admin using marked synthetic records | Authorized roles succeed only on test records; quantities/status/audit history match | PASS (live JWT), see table above; fixtures were seeded directly as `ready` |
| Admin-only missing/loss and chemical-correction success | Active admin | Admin succeeds on disposable records; lab aide remains denied at HTTP and RPC layers | PASS for admin success; lab-aide denials are listed above |
| Successful staff inventory and duty operations | Active, verified admin and lab aide | Role-appropriate operation succeeds on test-only inventory/profile state | NOT RUN: no existing inventory or duty state was changed |
| Direct Supabase reads of all lifecycle, damage, missing, and chemical tables | Student A targeting Student B's disposable lifecycle data | RLS returns no foreign rows | PARTIAL: return, damage, missing, and chemical-usage tables passed; all lifecycle tables not covered |

The current project was explicitly approved for disposable synthetic data.
For additional checks, use only synthetic test accounts and records, and keep
existing users and records unchanged. Record endpoint, identity role, expected
status or database result, actual result, and cleanup confirmation. Never
record email addresses, IDs, tokens, passwords, private records, or credentials.
