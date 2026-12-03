# main2 review — 30 November 2026

Reviewed commit: `4c2d760`, after the password-recovery and new-item branches were
merged. This review adds test tooling and documentation; it does not change the
application's booking or registration rules.

## Current behavior

Verified student login/registration, password recovery, role routing, student
inventory/cart/submission, student request history and receipts, staff queue
sorting/filtering/search, approval/disapproval/readiness, inventory creation and
guarded stock adjustment are connected. Gmail notification outbox processing and
staff duty assignment are covered by the existing API/SQL tests.

## Remaining findings

| Priority | Finding | Evidence and next action |
| --- | --- | --- |
| High | Unverified registration claims a university ID | `create_student_profile` runs on Auth INSERT and writes the unique ID before verification. An abandoned signup can block its legitimate owner. Provision the final identity after verification and define atomic conflict/recovery behavior. |
| High | Closing a tab loses booking retry identity | The cart uses local storage, while `StudentBookingRoute` saves form and submission key in session storage. Same-tab reload is tested and works; closing the tab can leave a cart with a new key after an uncertain save. Persist draft/form/key together and reconcile the saved result before starting a new submission. |
| Medium | Empty inventory refresh does not reconcile a draft | `BookingPage` only calls reconciliation when `inventory.length` is positive. A successful empty result leaves stale selections and stock-check feedback. Represent successful loading separately from the item count. |
| Medium | Date validation uses different timezones | `booking.js:localDate()` uses device time; database checks use Asia/Manila. Near midnight a form can accept a date the database rejects. Use Philippine calendar dates consistently and test multiple device timezones. |
| Medium | Creation has no browser timeout or replay contract | `adminInventory.createItem` has no default fetch timeout. The server bounds its RPC, but a stalled connection can leave the modal saving. A lost response can also produce a duplicate-code warning on retry. Add bounded waiting and explicit lookup/recovery by code; stock-adjustment replay is already separate and tested. |
| Planning | Submission abuse controls are not enforced | Payload limits and authentication exist, but per-account quotas are not present in the submission RPC. Limits need to cover direct RPC access as well as Express. |

These findings were checked against current source. The regression suite tests
working behavior; it does not mark the open findings above as fixed. In
particular, its booking reload test stays in the same tab and therefore does not
prove recovery after a tab is closed.

## Unfinished workflows

Staff Returns and Records are still explicit placeholders. Pickup/checkout,
student pending-booking edits/cancellation, expiry and stock release, partial
returns, damaged/missing inspection and repair, rationing, and inventory retirement
need their complete UI/API/database paths. Approval can reserve stock, so those
lifecycle paths remain necessary before operational use. Calendar and image
uploads stay deferred under the existing project decisions.

The previous README's read-only queue statements were stale: staff decisions,
notifications, inventory management and student records are now connected.
Earlier fixes for queue pagination, reviewed-submission replay, recovery callback
errors, category loading and inventory thresholds remain present.

## Verification boundaries

The complete `npm run check` passed locally: 75 client tests, 55 server tests,
18 database test results (migration checks, SQL files and permission assertions),
eight browser scenarios, lint and production build. Local execution used Node
24.22.1 and Edge. CI is configured for Node 22 and Playwright Chromium but has not
run on GitHub yet. The production build still warns about its main bundle being
larger than 500 kB.

The shared checks run client helpers/services, mocked Express routes, isolated
Postgres migrations and SQL contracts, frontend lint/build, and eight real-browser
page scenarios with mocked Auth/API responses. No live emails, passwords,
accounts, or hosted stock were changed by this review. SMTP acceptance/inbox
delivery, real email-link callbacks, deployment configuration and concurrent
transactions require separate integration checks.


## S4-01 implementation follow-up

The verified-registration migration and login recovery flow now address the
historical early-ID-claim finding. See [registration-recovery.md](registration-recovery.md)
for behavior, legacy migration handling and deployed acceptance. The migration was applied on 2026-12-02 with preservation checks and rolled-back
hosted SQL provisioning/recovery checks. Real Auth confirmation, inbox receipt
and concurrent-session acceptance remain pending; the earlier review table is
historical evidence.
