# Laboratory Equipment System — shared developer and agent context

Snapshot: **30 November 2026, Asia/Manila**. Audience: the four developers and their coding agents.

This is a project handoff, not a claim that every planned feature exists. Distinguish **merged implementation**, **branch-only work**, **verified behavior**, **agreed requirements**, and **proposals awaiting implementation**. Recheck Git, Trello, source and migrations when resuming: this file will become dated.

## 1. Start here

1. Read this file, then the current task and applicable `AGENTS.md` instructions. The current developer's explicit request takes precedence over historical notes.
2. Check `git status`, the current branch, current remote `main2`, and the branch diff. Do not overwrite another developer's work, untracked files, stashes or environment files.
3. Identify the relevant Sprint 4 card and its owner. Read its full acceptance criteria, not only its title or list position.
4. Use the existing architecture and approved design. Coordinate shared schema and routing contracts before changing them.
5. Run relevant tests. State precisely whether checks were local, mocked, isolated SQL, hosted rollback tests, real email delivery, browser checks, or deployment acceptance.

For a quick first pass, read sections 1–5, 12–15, and your assigned cards in section 19. Use the architecture, API, database and design sections as shared reference. This document does not authorize an agent to work through every team's card without a task assignment.

### Important links

- Repository: https://github.com/cmsc128-Sphen/Lab-Equipment-System
- Current integration target: **`main2`**. Confirm the PR base; do not assume `main`.
- Trello: https://trello.com/b/GNkupUO2
- Figma: https://www.figma.com/design/ZDwpMP3tRk4zyvx14o6V6f/142-Lab-Final-Project
- Unified design reference: https://www.figma.com/design/ZDwpMP3tRk4zyvx14o6V6f/142-Lab-Final-Project?node-id=200-54
- Work division: https://trello.com/c/DgvUHPFb
- Delivery order / route contracts / release gate: https://trello.com/c/CIlNChb9
- Sprint goal and rules: https://trello.com/c/LMqAlVFK

### Snapshot of the checkout used to write this document

- Local branch: `lunele_branch`, HEAD `0ea4228fb3c9d6ffbc7065dca13188fc88b848c1`.
- `origin/main2`: `2bfcc4651f9c3b2374064b5a0a9c8388405f1443` — unified test tooling.
- Branch merge base: `4c2d760` — merged new-inventory-item work.
- `lunele_branch` has two branch-only commits: `ac588c4` (persistent uncertain booking drafts) and `0ea4228` (successful empty inventory refresh).
- The branch lacks `main2`'s unified test-tooling commit. Merge/rebase the current `main2` deliberately; preserve the branch changes and add their regressions to the shared suite.
- Existing untracked `test-results/` was present before this handoff. It is not product source and was left untouched.
- Older stashes still exist. Their messages include `WIP on feat/submission-api`, `codex-preserve-supabase-before-main-merge`, and the old database boilerplate. Stash indices can change. Inspect contents before restoring anything; do not blindly apply `stash@{0}` from an old note.

## 2. Project purpose and history

Group Sphen is building a university chemistry laboratory equipment system. Students browse equipment, chemicals and disposables, request them for laboratory work, and follow request progress. Staff review requests, allocate stock, prepare items, record physical issue, inspect returns and maintain inventory/audit records.

The first sprint produced wireframes. Earlier coursework and backlog documents can conflict; newer confirmed activities and the current agreed workflow take priority. Initial Firebase/MongoDB plans and boilerplate are historical. **The current backend is Supabase Auth plus PostgreSQL, with an Express API.** Do not recreate Firebase code from an old attachment.

Business email was first planned with Brevo. Brevo verification was unsuccessful, and the implemented provider became **Gmail SMTP through Nodemailer using a Google app password**. Trello still contains Brevo wording; that wording is stale, not a requirement to migrate back.

Sprint 4 is the final sprint in the current plan. The board separates sprint work from optional next-semester extensions. The earlier one-week planning discussion is historical; no new deadline, team capacity or delivery promise is established by this handoff.

## 3. Team responsibilities

| Developer | Main workstream | Shared boundaries |
| --- | --- | --- |
| John Dave Valentin (JD) | Database lifecycle contracts, registration safety, abuse controls, email outbox/worker, missing/loss resolution, deployment | Reviews transactional stock/booking SQL and migrations with each feature owner |
| Marc Raven Sian | Auth/recovery UI, role navigation, staff booking review, physical pickup, staff return inspection and partial returns, duty UI | Coordinates `App.jsx`, shared navigation and staff-facing integration; works with JD on guarded operations |
| Lunele Iven Moscoso (Iven) | Student Home/My requests, booking/draft recovery, dates, pending edits/cancellation, return requests, chemical usage, overdue display | Supplies committed booking/return event contracts; coordinates student ownership and retry behavior |
| Ethan Sean Gapulan | Admin inventory, creation/metadata/stock changes, rationing, retirement, damaged-item repair/disposal, records, shared quality/release coordination | Coordinates reproducible checks and integration evidence; all members still write tests for their own features |

These are current Trello lead assignments, not permission to rewrite another workstream. Native member badges and historical authorship may differ from the description's lead. Shared schema changes go through JD and the affected owner; shared route changes go through Marc.

## 4. Confirmed product rules

### Identity and access

- Students register themselves. Ordinary registration does **not** require staff approval.
- Only exact `@up.edu.ph` addresses may self-register. Do not loosen this to accommodate a personal test inbox.
- Email verification is required before application access. Public signup must never grant staff/admin privileges from metadata.
- Stored roles are `student`, `lab_aid`, and `admin`. Unsupported roles fail closed.
- Staff accounts are assigned through a trusted administrative operation, not a public role selector.
- Students see their own requests and records. Staff have role-authorized review/inventory access.
- Duty is recipient eligibility, not authorization. Off-duty staff retain their authorized application access.
- New profiles default to Off duty. Signing in does not silently opt staff into alerts.

### Booking and pickup

- Inventory selection is a draft, not a reservation. Pending submissions do not deduct/reserve stock.
- Approval rechecks allocations and moves available stock to reserved stock atomically.
- **Approved**, **Ready for pickup**, and **physically picked up/claimed** are different states.
- Readiness must not reserve stock a second time. A ready email must not be sent merely because approval happened.
- Physical pickup/checkout is essential. Record actual issue, actor, collector and time, release any unissued allocation, and prevent repeated handover from changing stock twice.
- Students should be able to edit their own Pending request before staff preparation/review makes it ineligible. Resolve edit/review races using stored state and a version check; this path is not implemented yet.
- Cancellation/expiry releases only unissued reservations once. The plan uses explicit staff expiry after a configured pickup deadline; do not invent an automatic expiry schedule or deadline.

### Equipment, damage and missing items

- Good and damaged quantities are separate buckets. Example: six units with one damaged means students see **five available**; staff see five good and one damaged. Do not hide the entire catalogue item because one unit is damaged.
- A student return request is a report; it does not replenish stock. Only staff inspection confirms physical receipt and condition.
- Good received equipment becomes available; physically received damaged equipment enters unusable stock with condition notes and incident history.
- Partial returns remain open. Receiving one of two beakers returns only one unit; the other stays outstanding and may become overdue.
- **Not received / missing is not damaged.** Keep the quantity outstanding while investigating. If found, process its actual good/damaged receipt. Only an authorized admin can finalize a loss write-off with a reason and audit trail.
- Missing items must never be credited to available stock. Do not invent fines, automatic write-offs, or automatic closure at the due date.
- Repair moves verified repaired quantities from unusable to available. Disposal removes unusable quantity and total with an immutable record; it does not create available stock.
- Do not close a loan while reusable quantities remain unresolved.

### Chemicals and disposables

- JD clarified that issued chemicals are for the student's use; leftovers are discarded rather than returned to stock.
- At physical issue, chemicals/disposables are consumed/deducted, not treated as reusable checked-out equipment.
- Record issued, used and discarded chemical quantities with their unit and allowed precision. Used plus discarded must equal the issued quantity being reconciled; do not invent measurements or assume absent measurements are zero.
- Reconciliation must not deduct stock a second time. Chemicals-only bookings must not wait for a physical equipment return.
- Current return-policy values are `reusable`, `consumable_reconcile`, and `no_return`. `isReturnable` recognizes **`reusable`**, not a made-up `returnable` enum.

### Rationing, retirement and deferred features

- Rationed is independent of low stock. Staff should be able to set an optional per-request cap and explanation, displayed to students and enforced in submission/edit/allocation RPCs.
- Changing rationing must not silently rewrite existing approved allocations.
- Retire/reactivate catalogue items without deleting referenced history. Retirement is not disposal or a stock write-off.
- The availability calendar and audit-export extension were explicitly deferred to next semester.
- Image uploads remain deferred/closed for budget reasons. Preserve future image capability but do not claim uploads exist. Current schema has null-only image placeholders such as `profiles.profile_image` and `items.primary_image`; a separate working picture-table/storage workflow is not implemented.
- A student CSV export currently exists despite the deferred-export instruction. This is a code/plan discrepancy to reconcile with the owner, not proof that the entire optional audit-export feature is complete.

## 5. Logout, expired sessions and unresolved booking attempts

This distinction was clarified in the latest conversation and must not be flattened into a single logout rule.

- **Deliberate logout:** retain the existing product rule that logout clears the local cart and draft.
- **Session-expiry reauthentication:** the review recommendation is a separate recovery path that preserves the unresolved, account-scoped attempt so the same account can confirm the original request. Do not implement this by silently making every deliberate logout preserve drafts.
- An unresolved attempt means the client cannot tell whether submission committed. It is not the same as a normal unsent cart or a confirmed Pending booking in the database.
- A saved server booking survives logout independently of local browser cleanup.
- Store/retry the original submission key and payload until the outcome is resolved. Do not generate a new key merely because a response was lost, the tab was reopened, or the session expired.
- Never show one account's recovery data to another account. Account switching and shared computers must be considered explicitly.
- Discarding an unresolved local draft does not cancel an already-saved booking. Tell the student to inspect My requests before submitting a replacement.
- The screenshot from another agent that stated “JD wants unresolved attempts to survive sign-out” overstated the review. It was not authorization to change the deliberate-logout rule.
- The special reauthentication behavior is **not implemented** at this snapshot. See the three reproduced `lunele_branch` findings below.

## 6. Architecture and source map

| Layer | Current implementation |
| --- | --- |
| Frontend | React 19, Vite, React Router; JSX/JavaScript and CSS |
| API | Node.js/Express, user-scoped Supabase clients, bearer-token authentication |
| Auth | Supabase Auth; frontend persists sessions and detects callback sessions |
| Database | PostgreSQL on Supabase; RLS plus guarded SQL operations |
| Email | Server-side Nodemailer/Gmail SMTP and a durable database outbox |
| Checks on main2 | Node test runner, PGlite SQL contracts, Playwright browser tests, frontend lint/build, GitHub Actions configuration |

Key directories/files:

```text
client/src/
  App.jsx                         routes; preserve existing URLs/aliases
  components/PageNavigation.jsx  shared role navigation
  auth/                           AuthProvider, RequireAuth, login/register/recovery
  student/inventory/              student catalogue and selection
  student/inventoryCart.js         account-scoped cart; branch adds persistent booking draft
  student/booking/                 BookingPage, StudentBookingRoute, validation/reconciliation
  student/home/                   Home and My requests/detail UI
  admin/                          booking review and admin inventory
  services/                       HTTP contracts and normalization
  data/                           shared inventory loading/mapping
server/
  app.js                          middleware and routers; no listener on import
  index.js                        listener and optional email-worker lifecycle
  auth.js                         verified identity/profile/role checks
  bookings.js                     submission, student reads, staff queue/details/decisions
  inventory.js                    catalogue, categories, creation and stock adjustments
  staff.js                        own-account duty endpoint
  notifications.js                templates, SMTP transport and worker
  pickup.js                       configured collection instructions for ready receipts
database/
  schema.sql                      legacy baseline, not safe to rerun on a populated project
  student-bookings.sql             legacy submission foundation
  admin-bookings.sql               legacy review foundation
  booking-notifications.sql        connected booking/event operations
  staff-duty.sql                  duty and waiting-alert assignment
  gmail-notifications.sql         service-only worker claims/acknowledgements
  inventory-adjustments.sql       guarded operation-key stock adjustment
  inventory-creation.sql          guarded creation plus initial ledger transaction
  tests/                          rollback-oriented SQL assertions
supabase/migrations/               versioned incremental changes
tests/, scripts/, docs/            unified checks and review docs, on main2
```

`server/app.js` loads local environment settings but does not start workers on import. Keep imports testable and keep listener/worker startup in the guarded entry point.

## 7. Routing contracts

All paths are current implemented routes, not proposed replacements.

| Route | Role / behavior |
| --- | --- |
| `/login`, `/register` | Public account entry |
| `/forgot-password`, `/reset-password` | Public recovery pages; callback/session validation still applies |
| `/`, `/inventory` | Authenticated landing redirect by stored role |
| `/student/home` | Student landing page |
| `/inventory/students` | Student inventory |
| `/student/booking` | Student booking draft/submission |
| `/student/requests` | Owned records list |
| `/student/requests/:requestId` | Owned request detail/receipt; supports login return |
| `/inventory/admin` | Staff booking review, despite the historical URL name |
| `/admin/bookings` | Alias redirect to `/inventory/admin` |
| `/inventory/admin/items` | Actual staff inventory management |
| `/staff/inventory` | Alias redirect to `/inventory/admin/items` |
| `/staff/returns` | Explicit placeholder, not a working return-inspection page |
| `/staff/records` | Explicit placeholder, not a completed admin-records page |

Student navigation: Home / Inventory / Booking / My requests. Staff navigation: Bookings / Inventory / Returns / Records, plus saved duty control. Preserve exact active-link behavior so the Bookings link is not also active on the inventory-items page.

Earlier sketches such as `/inventory/students` versus `/inventory/admin` were routing ideas; use this actual contract. Keep safe aliases rather than replacing the whole route file from an older branch.

## 8. API contracts

The following paths are mounted below `/api`. Reads use the caller's token and stored identity. See the router source for payload validation and exact response envelopes.

| Method/path | Purpose |
| --- | --- |
| `GET /health`, `GET /api/health` | HTTP health |
| `GET /api/health/supabase` | Supabase Auth-settings reachability, not proof of database/table access |
| `GET /api/auth/me` | Verified account/profile check |
| `GET /api/items?page=1&limit=200` | Active student catalogue in active categories |
| `POST /api/bookings` | Atomic student request submission with stable key |
| `GET /api/bookings` | Owned request-header page |
| `GET /api/bookings/summary` | Owned aggregate summary |
| `GET /api/bookings/history` | Owned line/history rows with bounded filters/pagination |
| `GET /api/bookings/:id` | Owned request receipt; foreign/missing IDs both return 404 |
| `GET /api/admin/bookings` | Staff header pages with server-side search/status/date sorting |
| `GET /api/admin/bookings/:id` | Separate selected-request lines/details |
| `POST /api/admin/bookings/:id/decision` | Guarded approval, denial, readiness |
| `GET /api/admin/inventory` | Staff catalogue, including retired items and stock buckets |
| `GET /api/admin/categories` | Active categories for creation |
| `POST /api/admin/inventory` | New catalogue item plus initial stock/audit |
| `POST /api/admin/inventory/:id/adjust` | Guarded available-stock adjustment |
| `PATCH /api/staff/me/duty` | Explicit own duty boolean, not arbitrary profile updates |

Staff queue sort fields are `created_at`, `borrow_date`, and `return_date`; direction is `asc` or `desc`. Default is newest submitted first. Apply filtering/sorting before pagination with a unique ID tie-breaker. Preserve edits when list sorting changes; do not let sorting bypass required conflict refresh.

The catalogue currently downloads bounded pages for client-side filtering and rejects an incomplete or oversized catalogue. A future large-catalogue redesign needs server-side catalogue search; do not silently remove completeness checks.

## 9. Database and stock invariants

### Current tables

Core: `profiles`, `categories`, `items`, `requests`, `request_items`, `stock_movements`.
Notification additions: `notification_events`, `notification_deliveries`.
Supabase manages `auth.users`. Return requests/inspection lines, separate damage/missing incidents, repair resolutions and rationing fields still need agreed migrations; do not pretend they already exist because they are on Trello.

### Quantities and conservation

- Store quantities as **integer hundredths**, `quantity_scale = 100`.
- Examples: two pieces = `200`; `25.50 mL` = `2550`. Convert exactly once at the UI/service boundary.
- Piece counts and piece thresholds must be divisible by 100. Measured UI quantities support up to two decimals.
- JSON-facing values must fit JavaScript's safe integer range (`9007199254740991`). Do not silently round overflowing amounts.
- Current item conservation: `total = available + reserved + checked_out + unusable`, with nonnegative buckets.
- Approval: available down, reserved up, total unchanged.
- Equipment pickup plan: reserved down, checked-out up, total unchanged.
- Consumable issue plan: reserved down and total down; no reusable loan balance.
- Good equipment receipt plan: checked-out down, available up.
- Damaged equipment receipt plan: checked-out down, unusable up.
- Repair plan: unusable down, available up.
- Confirmed disposal/loss plan: remove the applicable unusable/checked-out quantity and total; never increase available.
- Every stock mutation must commit its audit entry and balances atomically. Ledger history is append-only.

### Request identity and snapshots

- `requests` has a unique `(requester_id, submission_key)` identity. A stable replay must return the existing request without new stock effects or notification events.
- Status keys currently allowed by schema: `pending`, `approved`, `ready`, `denied`, `cancelled`, `claimed`, `return_pending`, `closed`. Labels such as Disapproved and Ready for pickup differ from stored keys.
- Request headers and item lines preserve borrower/item snapshots. Metadata editing or retirement must not rewrite historical descriptions.
- Future independent outstanding/condition fields are necessary; a single status must not erase partial balances or inspection history.
- Version checks and row locks are authoritative. UI-disabled buttons alone do not protect mutations.

### Security model

- Normal accounts, including staff, do not receive blanket direct table-write access.
- Frontend uses a publishable key, never the server secret/service role.
- Express authenticates the token, requires verification and an active profile, and checks stored roles.
- RLS and directly callable RPCs must enforce ownership/authorization independently of Express.
- Privileged operations use a private `les_private` definer with a public invoker wrapper, explicit execution grants and an empty search path where implemented. Do not “fix” permissions by making an exposed function an unrestricted definer.
- New inventory functions independently require active, verified, unbanned, non-anonymous staff.
- The email worker's secret is server-only and limited to its required service operations; it is not a reason to replace user-scoped API clients.
- Role authorization never trusts editable user metadata. Supabase registration metadata cannot opt a student into staff/admin access.

### Mutation contracts that must survive merges

- `submit_booking`: validates dates, details, items, precision, stock and ownership; commits header/lines/events atomically; Pending does not reserve stock.
- `review_booking`: staff state/version/allocation checks; atomically reserves approved allocations and records decisions/events. Stale/repeated decisions cannot reserve twice.
- `adjust_inventory_stock`: requires persisted operation ID, original payload and expected version. A matching replay returns the original result even if its old expected version no longer matches. A reused key with different intent fails.
- `create_inventory_item`: unique code, valid active category/type/unit/policy/lengths/quantities; item plus nonzero initial-stock movement commit together. It does not yet have an operation-ID replay contract; recover uncertain creation by checking its code.
- `set_staff_duty`: changes only the caller's explicit duty value and atomically claims/releases eligible waiting alerts.
- `claim_notification` / `finish_notification`: service-only dispatch contracts. Do not make them callable as ordinary browser mutations.

### Migration history

The legacy bootstrap order is `database/schema.sql`, `database/student-bookings.sql`, `database/admin-bookings.sql`, followed by versioned migrations in filename order. The shared test runner verifies this order on a fresh isolated database. Supabase's managed Auth schema must exist for a real project.

| Migration | Purpose |
| --- | --- |
| `20261120121927_up_email_registration.sql` | UP-email trigger and student profile provisioning |
| `20261127204921_notification_outbox_tables.sql` | Notification event/delivery tables |
| `20261127211459_connect_booking_notification_events.sql` | Booking/decision producers connected transactionally |
| `20261128074622_staff_duty_notification_assignment.sql` | Duty and deferred staff-recipient assignment |
| `20261128174728_gmail_notification_worker.sql` | Worker claims/acknowledgements and eligibility checks |
| `20261130124932_guarded_inventory_adjustment.sql` | Safe operation-ID adjustments and monotonic item versions |
| `20261130134933_guarded_inventory_creation.sql` | Hardened creation and initial stock ledger |

The two inventory migrations were applied to the shared project during prior work, with hosted rollback-only verification. Recheck hosted state before changing it. Do not rerun the baseline against existing stock. Generate new migrations through the CLI, review SQL before applying, and keep standalone equivalents synchronized where this repository uses them.

## 10. Email, duty and dispatch

Current provider: **Gmail SMTP / Nodemailer**. A Google app-password name is only an account label, not a separate credential needed by the code. Supabase Auth verification/recovery mail and business booking notifications are separate flows; configuring the business worker does not configure Supabase Auth SMTP.

Current event names:

| Event | Audience / state |
| --- | --- |
| `booking.submitted` | Staff; connected |
| `booking.approved` | Owner; connected and distinct from readiness |
| `booking.denied` | Owner; connected |
| `booking.ready` | Owner; connected |
| `return.submitted` | Staff; planned until the return workflow exists |

Events and delivery records are created in the same transaction as the source operation. A failure to write the event rolls back the source change. Replaying a saved submission does not emit a second event. Reads/refreshes do not emit events. Each occurrence requires stable identity; future reopened/reapproved workflows need a persisted transition identity rather than a fresh random occurrence on every retry.

Recipient rules:

- Student address comes from the current verified Auth owner, never from a browser-supplied email field.
- New staff events can create one delivery per currently eligible on-duty staff member.
- If nobody is eligible, retain one queued/unassigned delivery.
- When a staff member goes On duty, atomically assign waiting alerts to that staff account. Do not broadcast the same waiting alert again to every later duty toggle.
- Recheck active/verified/unbanned/non-anonymous state, ownership or staff duty before sending. Release/reassign unsent claims when eligibility changes.

The dispatcher runs **inside the Node server process**, not as a required separate application. Its durable queue is in the database. A separate persistent dispatcher may become necessary for sleeping hosting; no deployed always-on execution guarantee is verified. Duty assignment queues work; the enabled worker actually sends it.

States include queued, sending, accepted, delivered, failed, uncertain and cancelled. **SMTP/provider acceptance is not proof of inbox delivery.** Unknown send/ack outcomes stay uncertain; do not blindly resend or claim exactly-once external delivery. Email retry must never repeat a booking decision or stock mutation.

The sender has delivered controlled test messages according to JD's prior reports, including the no-staff-available queue followed by an On duty assignment. That is historical manual evidence, not proof of every event/template/deployed workflow.

Remaining email gaps from source review:

- Templates need secure request-detail links; ready mail also needs configured collection instructions.
- Collection instructions are already available on a Ready receipt through `server/pickup.js`; do not assume they are therefore in the email template.
- Return alerts need the future `return.submitted` producer and workflow.
- Hosted worker scheduling/cold-start behavior and real deployed Auth/business delivery still need acceptance checks.
- Update stale Brevo card wording to Gmail when authorized; do not silently change providers to satisfy old descriptions.

See `database/notifications.md`, `database/staff-duty.sql`, `database/gmail-notifications.sql`, and `server/notifications.js`.

## 11. Design and UI direction

JD requested one consistent design based on the student booking request and the unified redesign, retaining existing working features. Do not invent a different visual system for inventory changes or return processing. New task states should extend the approved A/B/C procedure screens side by side in Figma when design work is requested.

The code's booking palette is:

| Token | Value | Use |
| --- | --- | --- |
| Brand | `#4a6252` | Branding surfaces |
| Primary | `#2f6b47` | Primary actions / active state |
| Primary hover | `#275a3c` | Hover |
| Primary soft | `#edf3ef` | Selected/background emphasis |
| Canvas | `#f5f6f5` | Page background |
| Surface | `#ffffff` | Cards/forms |
| Border | `#d5dad7` | Main separators |
| Soft border | `#e7ebe8` | Secondary separators |
| Text | `#2b312e` | Main content |
| Muted | `#5f6763` | Secondary content |
| Danger / soft danger | `#a33a3a` / `#f8eeee` | Errors/destructive feedback |
| Notice text/background/border | `#625738` / `#faf8f1` / `#e8e2cf` | Informational notices |

Confirmed staff-review UI refinements:

- Use **Pickup date**, not the confusing “Pickup / borrow date”.
- Use **Course / purpose** when the displayed value is course then purpose.
- Remove redundant borrower names from the request subtitle; borrower information already appears in the detail grid.
- Use one staff-notes/reason field. For denial, require that unified reason; do not restore two textboxes simply because an older Figma/card description had them.
- Remove implementation reminders such as “emails not connected” from normal product flow.
- Make the ready-for-pickup action green when approval makes it available; retain valid state-based disabling.
- Avoid fixed-height empty space in the detail card; let the container fit content.
- Highlight an active status dropdown in green. Apply search focus styling to the container without a second green box around the inner input.
- Preserve safe loading/error/conflict disabling while changing layout.
- Keyboard focus, cancel/escape behavior, usable dialogs and laptop/mobile checks remain acceptance work; a screenshot does not prove interactions are accessible.

## 12. Merged work versus branch-only work

### Implemented on main2 at this snapshot

- Verified registration/login, role checks, session restoration, password-recovery pages.
- Student Home, catalogue and cart, request submission, owned history and receipt deep links.
- Staff queue with bounded server search/filter/sorting, separate details, guarded approval/denial/readiness.
- Staff inventory, item creation, validated stock changes and operation-ID recovery.
- Notification outbox, Gmail worker, saved duty toggle and waiting-alert assignment.
- Unified tests and GitHub Actions configuration in `2bfcc46`.

Relevant merged checkpoints include navigation/receipt work (`9d9da8c`, merged via `d310836`), guarded stock work (`3e9b236`, merged via `204bc58`), password-recovery fix (`043e531`, merged via `c4ae45f`), creation hardening (`7634408`, merged via `4c2d760`), and tests (`2bfcc46`). Verify current history before using these IDs in a new PR.

### lunele_branch / PR #34 — not merged

PR: https://github.com/cmsc128-Sphen/Lab-Equipment-System/pull/34

The branch adds account-scoped persistent booking form/key/attempt storage, an unresolved-attempt recovery panel with locked payload, explicit corrupt-storage handling, and successful-empty-inventory reconciliation. It has 85 passing client tests at the reviewed head, and lint/build pass with the existing bundle-size warning.

Three issues were reproduced with a real browser and the real AuthProvider, mocking Supabase/API boundaries:

1. **Storage failure still sends a mutation.** `BookingPage` ignores `onFormChange()` returning false before `submitRequest`. The original key/payload may not be durable when a save happens. Do not issue a new mutation until its recoverable intent is persisted, or explicitly agree a different safe recovery contract.
2. **SESSION_EXPIRED hides the login action.** The error preserves `attempt`, entering recovery mode, but `!recovering` hides the feedback section containing “Sign in again”. Put the appropriate action in the recovery panel.
3. **The existing logout path deletes recovery data.** `clearInventoryCart` now calls `clearBookingDraft`, and AuthProvider uses that cleanup on logout/sign-out events. Deliberate logout should still clear data; build a distinct session-expiry recovery path instead of making all logouts persistent.

These are review findings, not fixes implemented by the reviewer. The branch's helper tests do not cover the complete AuthProvider/booking interaction. Merge current main2 test infrastructure, add actual expired-session/storage-failure/tab-close regressions, and update the shared booking test to expect the new “Check request status” recovery action where appropriate.

### Open main2 issues

- **S4-01:** Signup provisions a profile and claims its unique university ID before email verification. Define verified provisioning, competing claims and abandoned-signup recovery; do not reintroduce ordinary staff approval.
- **S4-02:** On main2, cart is local storage but form/key is session storage. Tab closure can lose retry identity. The branch above attempts this and still needs review fixes.
- **S4-03:** Main2 reconciles only a nonempty inventory response. The branch above attempts the empty-response fix; do not mark it merged based on branch tests.
- **S4-04:** Client booking validation uses device-local today; SQL uses Asia/Manila. Align calendar-day validation and test midnight/multiple device timezones.
- **S4-05:** Reviewed-status replay works, but do not claim a known root cause for the old first-attempt `/api/bookings` ECONNRESET without proxy/server evidence. A proxy reset alone is not proof of an Auth bug.
- **S4-08:** No per-account submission quotas cover direct RPC access yet. HTTP-only throttling is insufficient.
- Item creation lacks a default browser fetch timeout and operation-ID replay. Server RPC waiting is bounded; uncertain creation needs code lookup/recovery rather than choosing a new code.
- Missing email links/instructions and unfinished lifecycle paths remain as described above.

## 13. Sprint 4 delivery order

This order follows dependencies; it does not assign new deadlines.

1. **Reliability and shared contracts:** finish registration safety and draft/date fixes; agree S4-09 schema, state and operation contracts; extend cross-layer permission and abuse checks.
2. **Complete the booking lifecycle:** staff review acceptance, rationing-aware allocation, explicit preparation identity/time, physical pickup, pending edits and cancellation/unclaimed release. A request is not issued merely because it is Ready.
3. **Finish inventory management:** descriptive edits, rationing, retire/reactivate, while preserving working creation and safe adjustments.
4. **Return and condition lifecycle:** student return request, staff inspection, partial balances, damage, repair/disposal, missing investigation/admin loss resolution, chemical usage/discard accounting and derived overdue.
5. **Records and notifications:** expose authorized history/inspection evidence; wire return alerts and finish decision/Ready email content and delivery visibility.
6. **Deployment and release:** choose/verify hosting and persistent worker strategy, production API/auth URLs, run controlled end-to-end acceptance, record evidence and remaining limits.

Work can proceed in parallel where contracts are agreed. Do not build new frontend mocks that diverge from the agreed RPC/schema, or mark a page complete while its guarded operation is missing.

## 14. Local setup and environment

Node.js 22.12+ and npm are required. Windows/PowerShell users can use `npm.cmd` if execution policy blocks `npm.ps1`.

Application setup:

```bash
npm install --prefix client
npm install --prefix server
```

Copy each directory's `.env.example` to its own local `.env`; a teammate needs **both** client and server configuration. A server-only `.env` does not configure Vite's browser client. Use the same Supabase project URL and publishable key in both.

```dotenv
# client/.env — public configuration only
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=your_publishable_key

# server/.env
PORT=3000
CLIENT_ORIGINS=http://localhost:5173
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=your_publishable_key
SUPABASE_SECRET_KEY=server_only_worker_secret
EMAIL=project_sender@gmail.com
APP_PASSWORD=google_app_password
EMAIL_WORKER_ENABLED=false
PICKUP_INSTRUCTIONS="Collect your prepared items from laboratory staff. Have your request reference ready."
```

The worker secret/SMTP settings are needed only for enabled real dispatch, not the credential-free test suite. Never copy actual `.env` values, tokens, private addresses, Auth reset URLs or passwords into this document, Git, Trello or chat.

Run in two terminals:

```bash
npm run dev --prefix server
npm run dev --prefix client
```

Frontend: `http://localhost:5173`; API: `http://localhost:3000`. Vite proxies `/api` locally. Restart Vite after changing its environment variables. Login-configuration errors usually indicate the client env is absent; empty/HTML API responses can indicate the server/proxy is absent or reset, not malformed registration input.

Supabase Site/redirect configuration must permit the actual frontend origins and confirmation/recovery destinations, including `/reset-password`. Test localhost and deployment independently. Do not add a secret key to fix a frontend configuration problem. Do not weaken the university-email restriction for personal-inbox testing; use a separately agreed controlled test approach.

As of 2026-12-02, production inventory mock flags and fake admin inventory mutations are removed. Student and staff inventory use authenticated real reads. Hosted mock accounts, test bookings and mock inventory were removed; five Glassware equipment entries start with zero stock. Isolated automated fixtures and the standalone booking preview remain separate from production routes.

## 15. Unified tests and verification limits

Available on main2 commit `2bfcc46`; not yet merged into the reviewed `lunele_branch`.

From repository root:

```bash
npm ci
npm ci --prefix client
npm ci --prefix server
npx playwright install chromium
npm run check
```

On Windows with installed Edge, set `$env:PLAYWRIGHT_CHANNEL = 'msedge'` before browser checks if desired. The project suite uses normal installed dependencies; do not copy machine-specific scratch runtime paths into repository tests.

| Command | Purpose |
| --- | --- |
| `npm test` | Client + server + isolated database tests |
| `npm run test:client` | Discover `client/src/**/*.test.js`; `npm test` inside client also works on main2 |
| `npm run test:server` | Express/auth/inventory/booking/duty/email mocks |
| `npm run test:db` | Fresh PGlite database, baseline + seven migrations + nine SQL files + RPC permission assertions |
| `npm run test:browser` | Real browser, real routes/pages, controlled AuthContext and API/Supabase responses |
| `npm run check` | All tests, lint, production build and browser checks |

Latest full main2 verification: **75 client tests, 55 server tests, 18 database results, eight browser scenarios, lint and build passed**. Local runtime was Node 24.22.1 and Edge. GitHub workflow is configured for Node 22 and Playwright Chromium; a successful remote CI run was not verified in this conversation. Build retains a main-bundle-size warning above 500 kB.

Browser scenarios cover role navigation, expired recovery links, sign-out feedback, category-loading race/threshold display, staff edits across sorting/conflicts, booking response loss/same-tab reload/reviewed replay, stock response loss with persistent operation IDs, and receipt login/readiness/expiry/account switching.

Important limitations:

- The shared browser harness uses controlled AuthContext and Supabase responses; it does **not** test the full real AuthProvider lifecycle. The later branch review used a separate real-AuthProvider browser reproduction and found the recovery defects above. Promote that scenario into durable regression coverage.
- Main2's booking browser case proves **same-tab reload**, not closing a tab and reopening it.
- PGlite runs real SQL with a minimal stand-in for Supabase-managed Auth objects. It is not a hosted JWT/email callback test or a multi-transaction concurrency test.
- Existing API tests mock remote calls. SMTP tests use mock transports. Inbox delivery is separate from provider acceptance.
- No live email, hosted account/password or real stock was changed by the full main2 review/test-tooling work.
- Future checkout/returns/repair/loss/deployed workflows are not covered merely because old helper tests pass.

Add tests at the actual failing boundary. For a mutation, cover authorization, validation, stale versions, repeated/unknown responses, stock conservation and account switching where relevant. Avoid tests that only mirror implementation helper calls.

Workflow: `.github/workflows/checks.yml` runs the same command for PRs/pushes to main/main2, with bounded runtime and failure traces/screenshots. It does not configure branch protection or deploy the app. CI should need no live credentials or SMTP secrets.

## 16. Deployment and release planning

Free hosting was requested, but **no final hosting provider or working production deployment was verified**. Do not present a candidate provider as chosen. Confirm current free-tier/runtime limits before recommending a host.

S4-40 must cover frontend deep-link fallback, real production `/api` routing, backend CORS, Supabase confirmation/recovery URLs and a durable notification-dispatch strategy. Vite's development proxy does not deploy Express. A sleeping server does not dispatch queued mail while asleep simply because the outbox is durable.

Final release acceptance must use an integrated deployed commit with controlled real accounts/recipients: registration/verification/login, submit once, pending edit, approve/prepare/pickup, student/staff records, partial/final inspection, damage/repair/missing handling, chemical consumption/discarding, and on-duty decision/ready/return alerts. Record stakeholder acceptance and known limits. Mock results do not replace this gate.

## 17. Collaboration and code conventions

- Extend the current architecture; avoid unrelated redesigns or replacing whole files from old branches.
- Use readable names, natural nesting and consistent indentation. JD prefers blank lines between standalone declarations/statements and meaningful logical groups; do not reformat unrelated code.
- Tests should have descriptive scenario names and short explanatory comments. Keep fixtures outside production logic when practical.
- Process logs should identify starts, outcomes and safe next actions. Never log secrets, passwords, access tokens, private email payloads or provider error dumps. A completed HTTP request is not proof of durable success or delivered mail.
- Keep product UI free of implementation-only reminders. Preserve the approved layout while replacing demo data incrementally.
- Keep `App.jsx` focused on routing and shared navigation in its component. Coordinate route edits rather than overwriting another member's integration.
- Keep payload quantities, enums, ownership and operation-key semantics consistent across form, service, API and SQL.
- Do not assume authorization by hiding a button. Test the direct RPC and ordinary account behavior.
- Never reset shared inventory or seed over production data to make tests pass. Use disposable databases/rollback fixtures, and remember sequences can advance even when transactions roll back.
- Do not restore old stashes automatically. The code-freeze restoration was already revisited; inspect actual current files first.
- Unless specifically authorized, leave commits/pushes/Trello moves/messages to others separate from a read-only review. Completion suggestions are not proof a card has been moved.

## 18. Older source material and known inconsistencies

The initial conversation supplied project proposal, PACT analysis, personas, requirements/design activities, risk management, sprint report, product backlog, MongoDB database design, Figma screenshots and evaluation feedback. Their file names included:

- `Activity #0_ Project Proposal.pdf`
- `Activity 2 project PACT analysis.pdf`
- `act1 and 2.pdf` and `act1 and 2 (1).pdf`
- `CMSC134_Act3_LaboratoryEquipmentSystem.pdf`
- `CMSC134_ACT4_LES_Persona.docx.pdf`
- `CMSC128-LES-SprintPR1.pdf`
- `LaboratoryEquipmentSystem_RiskMgt.pdf`
- `Product Backlog.xlsx`
- `Equipment Logger MongoDB Database Design.pdf`
- `CMSC134_Evaluation_for_Sphen.pdf`
- `142 Lab Final Project*.png` and later unified-booking screenshots.

These attachments were not re-extracted while writing this handoff. Do not claim this document reproduces their full contents. Use them as historical sources if accessible, prioritize newer confirmed decisions, and check current source/design before implementing an older requirement. Course-presentation instructions inside attachments are not authorization to upload/publish anything.

Other stale-source traps:

- Older README content described a read-only Pending queue and no student records; merged main2 now has decisions and records.
- Old branch code calls stock adjustment without `operationId`; hosted SQL now requires the guarded contract.
- Trello email cards still mention Brevo although Gmail is implemented.
- A Trello denial-dialog requirement predates JD's explicit unified-reason-field preference.
- The board can mark a card Done while its linked evidence remains absent. Capture commit/tests/limits rather than inventing acceptance history.
- Out-of-stock, low-stock, rationed, damaged, missing and retired are distinct concepts; do not combine them into one status.

## 19. Live Trello snapshot and full acceptance appendix

The following sections are copied from the live board at handoff time. They are planning requirements and workflow status, not independent proof of implementation. The confirmed decisions and discrepancies above explain stale requirements. Update card wording through an authorized board task rather than silently treating an older description as the latest instruction.

### Sprint 4 index

| Card | Lead | Board state | Outcome |
| --- | --- | --- | --- |
| [S4-01](https://trello.com/c/fPrOMpna) | JD | Current Sprint [4] — To Do | Unverified registration → university ID remains recoverable |
| [S4-02](https://trello.com/c/IWyYzfo4) | Iven | Current Sprint [4] — To Do | Uncertain booking draft → same request after tab reopening |
| [S4-03](https://trello.com/c/UfdQfUMq) | Iven | Current Sprint [4] — To Do | Successful empty inventory refresh → stale draft items cleared |
| [S4-04](https://trello.com/c/Ia2TyfoW) | Iven | Current Sprint [4] — To Do | Booking dates on any device → Philippine validation agrees |
| [S4-05](https://trello.com/c/rxLkYYGi) | Iven | Current Sprint [4] — To Do | First submission or lost response → safe recovery and actual status |
| [S4-06](https://trello.com/c/6kT9eiio) | Marc | Done [4] | Staff queue → server-side search, date sorting and bounded pages |
| [S4-07](https://trello.com/c/09uFnDOc) | Marc | Current Sprint [4] — To Do | Unauthorized route/API/RPC request → denied across new workflows |
| [S4-08](https://trello.com/c/BY7c5A39) | JD | Current Sprint [4] — To Do | Repeated direct submissions → enforced abuse limits |
| [S4-09](https://trello.com/c/4egeLTtu) | JD | Current Sprint [4] — To Do | Lifecycle contracts → constrained data and guarded operations |
| [S4-10](https://trello.com/c/FQipoOUL) | Marc | In Progress [4] | Role navigation → connected pages using the approved design |
| [S4-11](https://trello.com/c/hpkM2tBI) | Marc | Review & Test [4] | Forgotten password → reset or recoverable expired-link state |
| [S4-12](https://trello.com/c/FNnLp3i7) | Iven | Done [4] | Student home opens → live summaries and recent requests |
| [S4-13](https://trello.com/c/VYQTt0rH) | Iven | Review & Test [4] | My requests opens → own current and past booking details |
| [S4-14](https://trello.com/c/UsOWNIUY) | Iven | Current Sprint [4] — To Do | Own Pending booking → revised request or staff-review conflict |
| [S4-15](https://trello.com/c/pDhKcI0J) | Marc | Review & Test [4] | Pending request → approved with durable allocations |
| [S4-16](https://trello.com/c/Kk8fCGbR) | Marc | Review & Test [4] | Pending request → disapproved with a visible reason |
| [S4-17](https://trello.com/c/VWLC63xJ) | Marc | Review & Test [4] | Approved allocation → prepared and ready for pickup |
| [S4-18](https://trello.com/c/mXjs42wu) | Marc | Current Sprint [4] — To Do | Ready booking → verified pickup with actual issued stock |
| [S4-19](https://trello.com/c/oqgoOESB) | Iven | Current Sprint [4] — To Do | Cancelled or unclaimed booking → reservation released once |
| [S4-20](https://trello.com/c/fB8MtP2F) | Ethan | Done [4] | Admin inventory opens → good, reserved, borrowed and damaged balances |
| [S4-21](https://trello.com/c/TeBeFqyo) | Ethan | Done [4] | New inventory item → validated saved catalogue entry |
| [S4-22](https://trello.com/c/mffUmPMT) | Ethan | Current Sprint [4] — To Do | Existing inventory details → audited edit with history intact |
| [S4-23](https://trello.com/c/AE3XL5ec) | Ethan | Done [4] | Stock adjustment → confirmed audited balance change |
| [S4-24](https://trello.com/c/b4ENAC1N) | Ethan | Current Sprint [4] — To Do | Inventory marked rationed → visible enforceable quantity policy |
| [S4-25](https://trello.com/c/HiFFwsJK) | Ethan | Current Sprint [4] — To Do | Inventory item retired → new selection blocked, history retained |
| [S4-26](https://trello.com/c/vO9N9el0) | Iven | Current Sprint [4] — To Do | Borrowed equipment → return request awaiting inspection |
| [S4-27](https://trello.com/c/rxfJwKoZ) | Marc | Current Sprint [4] — To Do | Received return → staff-verified good and damaged quantities |
| [S4-28](https://trello.com/c/mVFWNBEo) | Marc | Current Sprint [4] — To Do | Partial return → remaining equipment stays outstanding |
| [S4-29](https://trello.com/c/1lKXNHkF) | Ethan | Current Sprint [4] — To Do | Damaged item → repaired available stock or recorded disposal |
| [S4-30](https://trello.com/c/RhEE9wWq) | JD | Current Sprint [4] — To Do | Not received item → missing investigation or authorized loss resolution |
| [S4-31](https://trello.com/c/i8jDqHjI) | Iven | Current Sprint [4] — To Do | Issued chemical → recorded usage and discarded remainder |
| [S4-32](https://trello.com/c/OREjfFhP) | Iven | Current Sprint [4] — To Do | Past-due outstanding equipment → derived overdue state |
| [S4-33](https://trello.com/c/WaCOKaCu) | Ethan | Current Sprint [4] — To Do | Staff records opens → searchable current and historical audit details |
| [S4-34](https://trello.com/c/owker7P2) | Marc | Done [4] | Staff toggles duty → saved recipient eligibility |
| [S4-35](https://trello.com/c/S73ti25l) | JD | In Progress [4] | Saved notification event → Brevo delivery with retry evidence |
| [S4-36](https://trello.com/c/ZfCSPYWz) | JD | Review & Test [4] | Committed approval or denial → student decision notification |
| [S4-37](https://trello.com/c/hS2TyfhB) | JD | Review & Test [4] | New Ready transition → student pickup notification |
| [S4-38](https://trello.com/c/p7xqUF7o) | JD | Review & Test [4] | New booking or return → eligible on-duty staff alert |
| [S4-39](https://trello.com/c/j3lqSGJt) | Ethan | Review & Test [4] | Clean checkout → repeatable tests and release checks |
| [S4-40](https://trello.com/c/h0o7wxlE) | JD | Current Sprint [4] — To Do | Production URL → working API, auth links and safe deployment |
| [S4-41](https://trello.com/c/C0kEPDbG) | Ethan | Current Sprint [4] — To Do | Final student-to-staff workflow → accepted Sprint 4 release |

### Detailed acceptance criteria

#### S4-01 | Unverified registration → university ID remains recoverable

- Card: https://trello.com/c/fPrOMpna/57-s4-01-unverified-registration-%E2%86%92-university-id-remains-recoverable
- Lead: JD
- Current board state: Current Sprint [4] — To Do
- Dependencies: None; refine contract before implementation

- [ ] Keep self-service registration restricted to @up.edu.ph; ordinary accounts always start as students without staff approval.
- [ ] Replace the early permanent ID claim with a verified-identity provisioning/recovery design; competing verification attempts cannot claim the same ID.
- [ ] An abandoned or malicious unverified signup cannot indefinitely block the legitimate student; recovery does not transfer an already verified identity.
- [ ] Verify duplicate email/ID, concurrent claims, expired confirmation and recovery paths; migrate existing unverified profiles safely.

Board context (may contain historical wording):

Carryover REG-01. Inspect supabase/migrations/20261120121927_up_email_registration.sql; do not grant students role/profile administration.

#### S4-02 | Uncertain booking draft → same request after tab reopening

- Card: https://trello.com/c/IWyYzfo4/58-s4-02-uncertain-booking-draft-%E2%86%92-same-request-after-tab-reopening
- Lead: Iven
- Current board state: Current Sprint [4] — To Do
- Dependencies: None; refine contract before implementation

- [ ] Persist the account-specific cart, form and submission key together until save outcome is resolved or the user explicitly discards the draft.
- [ ] After a commit with a lost response, close/reopen the tab and retry: the original reference returns without another request.
- [ ] Edits after an uncertain attempt require reconciliation with the existing result rather than silently replacing its key.
- [ ] Account switching/logout cannot expose another student's draft; storage failure shows actionable feedback instead of false persistence.

Board context (may contain historical wording):

Carryover BOOK-01; reuse existing submit_booking idempotency and account-scoped cart.

#### S4-03 | Successful empty inventory refresh → stale draft items cleared

- Card: https://trello.com/c/UfdQfUMq/59-s4-03-successful-empty-inventory-refresh-%E2%86%92-stale-draft-items-cleared
- Lead: Iven
- Current board state: Current Sprint [4] — To Do
- Dependencies: None; refine contract before implementation

- [ ] Track a completed inventory load separately from whether the result contains rows.
- [ ] A successful empty refresh removes/reconciles stale selections and ends stock-refresh feedback.
- [ ] A failed fetch remains an error and does not pretend stock was authoritatively emptied.
- [ ] Cover active-to-empty results, partial removals and retry while retaining valid form values.

Board context (may contain historical wording):

Carryover BOOK-03: BookingPage.jsx currently gates reconciliation on inventory.length.

#### S4-04 | Booking dates on any device → Philippine validation agrees

- Card: https://trello.com/c/Ia2TyfoW/60-s4-04-booking-dates-on-any-device-%E2%86%92-philippine-validation-agrees
- Lead: Iven
- Current board state: Current Sprint [4] — To Do
- Dependencies: None; refine contract before implementation

- [ ] Use Asia/Manila consistently for today, due/overdue boundaries and client/server date checks.
- [ ] Keep date-only values stable without converting a calendar date into a different UTC date.
- [ ] Test devices on both sides of Philippine midnight and invalid/reversed/past borrowing dates.
- [ ] Do not silently add an unconfirmed advance-notice or requester-specific return policy.

Board context (may contain historical wording):

Carryover BOOK-04; preserve existing validated date rules until laboratory policy is confirmed.

#### S4-05 | First submission or lost response → safe recovery and actual status

- Card: https://trello.com/c/rxLkYYGi/61-s4-05-first-submission-or-lost-response-%E2%86%92-safe-recovery-and-actual-status
- Lead: Iven
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-02

- [ ] Investigate the reported first-attempt /api/bookings ECONNRESET using client, proxy and server evidence; record cause before claiming a fix.
- [ ] Network interruption, backend restart/cold start, non-JSON response and expired session produce useful feedback without losing the draft.
- [ ] Replay after staff approval/denial confirms the saved request and displays its actual status rather than accepting only Pending.
- [ ] Never blindly create a new submission key or retry an unsafe mutation; verify one saved booking after a committed-but-response-lost attempt.

Board context (may contain historical wording):

Carryover BOOK-02 verification and reported first-submit error. The stashed loadAccount changes also need review; do not assume the proxy reset is an auth bug.

#### S4-06 | Staff queue → server-side search, date sorting and bounded pages

- Card: https://trello.com/c/6kT9eiio/62-s4-06-staff-queue-%E2%86%92-server-side-search-date-sorting-and-bounded-pages
- Lead: Marc
- Current board state: Done [4]
- Dependencies: None; refine contract before implementation

- [ ] Move status/search/pagination to the server with stable ordering and useful totals; switching filters resets the page.
- [ ] Load request lines/details only for the selected request or through bounded detail pagination.
- [ ] Valid large queues must not fail because the client loads over 5,000 requests or a list response includes over 10,000 lines.
- [ ] Keep loading, no requests, no matches, access denied and read failure distinct; stale responses cannot replace the current selection.
- [ ] Provide a clearly labelled Sort by control for Submitted date, Pickup date and Expected return date, with ascending/descending order. Submitted supports newest/oldest first; pickup/return support earliest/latest first. Show the active sort field and direction.
- [ ] Apply the selected sort server-side to the full matching result set before pagination, together with search/status filters; do not sort only the current client page. Default to Submitted date, newest first.
- [ ] Reset pagination to page 1 when sort field/direction or search/status filters change. Preserve the selected sort during refresh and status filtering within the page.
- [ ] Use a deterministic unique-ID tie-breaker for equal dates, validate allowed sort fields/directions on the server, and verify equal-date rows do not repeat/disappear while paging an unchanged result set.
- [ ] Verify every date/direction, combined search/status filters, page reset and refresh. Display/search dates consistently without device-timezone shifts; stale responses cannot replace a newer filter/sort result.

Board context (may contain historical wording):

Carryover QUEUE-01. Reconcile this with the stash that restores All/status review, rather than reinstating complete-history downloads.

#### S4-07 | Unauthorized route/API/RPC request → denied across new workflows

- Card: https://trello.com/c/09uFnDOc/30-s4-07-unauthorized-route-api-rpc-request-%E2%86%92-denied-across-new-workflows
- Lead: Marc
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-09

- [ ] Signed-out clients cannot read protected records; Student A cannot read or mutate Student B's booking, return or identity.
- [ ] Students cannot change roles/duty/stock/conditions/staff decisions; only active verified authorized staff can inspect or manage inventory.
- [ ] Check Express, RLS and directly callable RPC authorization with ordinary sessions; a hidden button or route guard alone is insufficient.
- [ ] Preserve evidence from the existing security card and extend it to edits, returns, duty, records and new stock operations; keep server secrets out of the browser.

Board context (may contain historical wording):

Carryover from the existing security-verification card. Preserve original membership and link; no completion is inferred from existing policies.

#### S4-08 | Repeated direct submissions → enforced abuse limits

- Card: https://trello.com/c/BY7c5A39/63-s4-08-repeated-direct-submissions-%E2%86%92-enforced-abuse-limits
- Lead: JD
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-09

- [ ] Agree and document configurable request/return submission limits and a clear retry/reset response before implementation.
- [ ] Enforce limits at the trusted database operation as well as Express so direct Supabase RPC calls cannot bypass them.
- [ ] Replaying an existing operation returns its saved outcome rather than consuming a fresh submission allowance.
- [ ] Verify concurrent requests, account isolation and legitimate retries; do not rely only on disabling frontend buttons.

#### S4-09 | Lifecycle contracts → constrained data and guarded operations

- Card: https://trello.com/c/4egeLTtu/64-s4-09-lifecycle-contracts-%E2%86%92-constrained-data-and-guarded-operations
- Lead: JD
- Current board state: Current Sprint [4] — To Do
- Dependencies: None; refine contract before implementation

- [ ] Add versioned migrations for return submissions/lines, inspections, condition incidents/repair resolutions, rationing rules and notification delivery records as needed.
- [ ] Preserve integer hundredths, whole-piece constraints, request/item snapshots and the stock conservation rules through reserve/release/checkout/return/write-off.
- [ ] Define allowed status transitions and independent outstanding/overdue/condition fields; never use a single booking status to erase a partial balance.
- [ ] Each mutation validates stored role/ownership/current state, locks/version-checks affected data, commits atomically and has a persistent operation key for safe replay.

Board context (may contain historical wording):

Foundation for S4-14 onward. Reuse existing profiles/items/requests/request_items/stock_movements and review RPC; do not reset the hosted database or add image storage. Chemicals are consumed on actual issue, not reservation.

#### S4-10 | Role navigation → connected pages using the approved design

- Card: https://trello.com/c/FQipoOUL/65-s4-10-role-navigation-%E2%86%92-connected-pages-using-the-approved-design
- Lead: Marc
- Current board state: In Progress [4]
- Dependencies: None; refine contract before implementation

- [ ] Reuse the Unified redesign and latest corrected A/B/C procedure screens; keep header, typography, table spacing, badges, form helpers and button roles consistent.
- [ ] Connect student Home/Inventory/Booking/My requests and staff Bookings/Inventory/Returns/Records without dead navigation.
- [ ] Preserve existing URLs with redirects where necessary; distinguish booking review from actual inventory management.
- [ ] New dialogs support keyboard focus/cancel, clear required fields, readable errors, safe waiting states and laptop/mobile layouts; calendar/export/upload controls must be absent or clearly deferred.

Board context (may contain historical wording):

Reference https://www.figma.com/design/ZDwpMP3tRk4zyvx14o6V6f/142-Lab-Final-Project?node-id=200-54 . Apply evaluation pp 3–4, 9–11, 13–14, 16–21. This card unifies shared components; each feature card still owns its functional UI.

#### S4-11 | Forgotten password → reset or recoverable expired-link state

- Card: https://trello.com/c/hpkM2tBI/49-s4-11-forgotten-password-%E2%86%92-reset-or-recoverable-expired-link-state
- Lead: Marc
- Current board state: Review & Test [4]
- Dependencies: S4-10

- [ ] Add Forgot password, acknowledgement and reset-password pages using approved Auth redirects and Supabase recovery sessions.
- [ ] Show safe acknowledgement without disclosing account existence; invalid/expired links offer a new recovery attempt.
- [ ] Validate password requirements, clear sensitive inputs appropriately and verify successful subsequent login.
- [ ] Keep tokens/passwords out of logs; verify links against both local and deployed frontend origins.

#### S4-12 | Student home opens → live summaries and recent requests

- Card: https://trello.com/c/FNnLp3i7/66-s4-12-student-home-opens-%E2%86%92-live-summaries-and-recent-requests
- Lead: Iven
- Current board state: Done [4]
- Dependencies: S4-10, S4-13

- [ ] Implement Figma's student Home using the signed-in identity and owned records.
- [ ] Show real pending/ready/borrowed/overdue summaries and recent requests with working detail links; never hard-code example counts.
- [ ] Empty history gives useful Inventory/Booking actions; loading and fetch failure do not show misleading zero totals.
- [ ] Refresh and account switching retain correct ownership; summary totals use server aggregates or complete query scope, not only the visible page.

#### S4-13 | My requests opens → own current and past booking details

- Card: https://trello.com/c/VYQTt0rH/45-s4-13-my-requests-opens-%E2%86%92-own-current-and-past-booking-details
- Lead: Iven
- Current board state: Review & Test [4]
- Dependencies: S4-10

- [ ] Build the missing My requests list and details UI using the existing ownership-scoped GET /api/bookings and GET /api/bookings/:id as a starting point.
- [ ] Support bounded search/status/date filtering and stable pagination across current/past requests; show reference, dates, allocations, notes and actual saved status.
- [ ] Show outstanding quantities, inspection history and available next actions as lifecycle cards are connected.
- [ ] Deep links, refresh, empty results, read failure and guessed foreign IDs work correctly; omit deferred export/calendar controls.

Board context (may contain historical wording):

Split list/detail implementation within this card only if the team needs separate reviewable slices; do not rebuild already available ownership-scoped reads.

#### S4-14 | Own Pending booking → revised request or staff-review conflict

- Card: https://trello.com/c/UsOWNIUY/67-s4-14-own-pending-booking-%E2%86%92-revised-request-or-staff-review-conflict
- Lead: Iven
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-09, S4-13

- [ ] Allow the owner to edit quantities/items/course/purpose/dates while the stored request is Pending, preserving its reference.
- [ ] Reuse booking form validation and authoritatively recheck active inventory, limits and dates; record the revision.
- [ ] Reject edits once approved/denied/ready/claimed; if staff review races with the edit, only the valid transition wins and the loser sees current data.
- [ ] Repeated save cannot duplicate lines/requests or silently overwrite a newer revision; errors preserve the user's unsaved edits.

Board context (may contain historical wording):

Working rule: Pending only. Supporting edits to an already approved but unprepared booking would require a separate re-review/release design and is outside this card.

#### S4-15 | Pending request → approved with durable allocations

- Card: https://trello.com/c/pDhKcI0J/36-s4-15-pending-request-%E2%86%92-approved-with-durable-allocations
- Lead: Marc
- Current board state: Review & Test [4]
- Dependencies: S4-09, S4-06

- [ ] Review/reintegrate the stashed older admin layout and working guarded review path against current main; preserve current auth and student APIs.
- [ ] Only authorized staff can approve a still-Pending request with at least one valid allocation; show requested, allocated, available and rationed quantities clearly.
- [ ] Recheck quantities/units/limits and reserve stock atomically with reviewer/time/notes and stock ledger records.
- [ ] Concurrent approvals and repeated requests cannot reserve twice; changed stock or stale versions require refresh and deliberate review; saved allocations survive reload.

Board context (may contain historical wording):

Reminder: restoration is in stash@{0} from the code freeze; inspect its contents rather than blindly applying the entire stash. Planning only: no code unstashed by this board update.

#### S4-16 | Pending request → disapproved with a visible reason

- Card: https://trello.com/c/Kk8fCGbR/37-s4-16-pending-request-%E2%86%92-disapproved-with-a-visible-reason
- Lead: Marc
- Current board state: Review & Test [4]
- Dependencies: S4-09, S4-15

- [ ] Use Figma's Disapprove confirmation dialog so the reason is requested only for that action; Cancel changes nothing.
- [ ] Require a nonblank student-visible reason and a current Pending version through the secured API/RPC.
- [ ] Save reviewer/time/reason without reserving or deducting stock; reviewed requests cannot be decided again.
- [ ] After refresh the student sees the saved reason and status; repeat/stale requests cannot overwrite another decision.

#### S4-17 | Approved allocation → prepared and ready for pickup

- Card: https://trello.com/c/VWLC63xJ/39-s4-17-approved-allocation-%E2%86%92-prepared-and-ready-for-pickup
- Lead: Marc
- Current board state: Review & Test [4]
- Dependencies: S4-15

- [ ] Only authorized staff can mark an Approved booking Ready after confirming preparation.
- [ ] Persist preparation actor/time and readiness without allocating or decrementing stock again.
- [ ] Pending, denied, cancelled and claimed requests reject this transition; replay is harmless and stale data is reported.
- [ ] Student detail and staff queue show the saved readiness after refresh; email delivery is tracked separately.

#### S4-18 | Ready booking → verified pickup with actual issued stock

- Card: https://trello.com/c/mXjs42wu/40-s4-18-ready-booking-%E2%86%92-verified-pickup-with-actual-issued-stock
- Lead: Marc
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-09, S4-17

- [ ] Staff confirm physical handover from a Ready booking and record actual issued quantities no greater than its allocations.
- [ ] Move reusable equipment from reserved to checked-out; issue chemicals/disposables as consumed stock, decrementing total exactly once.
- [ ] Confirm a handover once and record actual issued quantities; release every unissued part of its allocation in the same operation, with a reason, rather than leaving invisible reservations.
- [ ] Save collector/actor/time/line movements atomically; show return actions only for issued returnable equipment and record zero/partial/repeated/concurrent handovers safely.

Board context (may contain historical wording):

Latest user decision: chemicals issued to the student are not returned to shared stock; unused remainder is discarded and may be recorded later as usage/disposal information. Approval alone is not consumption.

#### S4-19 | Cancelled or unclaimed booking → reservation released once

- Card: https://trello.com/c/oqgoOESB/68-s4-19-cancelled-or-unclaimed-booking-%E2%86%92-reservation-released-once
- Lead: Iven
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-09, S4-15, S4-17

- [ ] Owner cancellation is allowed while Pending; authorized staff can cancel uncollected Approved/Ready requests with a recorded reason.
- [ ] Provide an explicit staff Expire unclaimed action after the configured pickup deadline; do not invent an automatic expiry time or scheduler.
- [ ] Release only unissued reserved quantities atomically and record the cancellation/expiry reason and actor; never release already claimed equipment.
- [ ] Invalid states, repeated operations and races with pickup cannot inflate available stock; student/staff details show the terminal result.

Board context (may contain historical wording):

Initial release policy for refinement: staff expiry is manual after a defined deadline; automatic scheduling is not required for this final-sprint slice.

#### S4-20 | Admin inventory opens → good, reserved, borrowed and damaged balances

- Card: https://trello.com/c/fB8MtP2F/69-s4-20-admin-inventory-opens-%E2%86%92-good-reserved-borrowed-and-damaged-balances
- Lead: Ethan
- Current board state: Done [4]
- Dependencies: S4-09, S4-10

The live card currently has no explicit Acceptance checks section. Refine the criteria from the agreed outcome and verify the implementation; do not invent checked-off evidence.

#### S4-21 | New inventory item → validated saved catalogue entry

- Card: https://trello.com/c/TeBeFqyo/70-s4-21-new-inventory-item-%E2%86%92-validated-saved-catalogue-entry
- Lead: Ethan
- Current board state: Done [4]
- Dependencies: S4-09, S4-20

- [ ] Authorized staff enter a unique item code, name, category/type, unit, return policy, location and initial stock through an Add item form.
- [ ] Reject duplicate codes, inconsistent category/type/units, negative amounts, fractional pieces and excessive decimal precision.
- [ ] Create the item and any nonzero initial stock ledger entry atomically with actor/reason; failed creation leaves no half-created entry.
- [ ] Refresh both catalogues to show the real saved item and eligible quantity; keep image uploads disabled.

#### S4-22 | Existing inventory details → audited edit with history intact

- Card: https://trello.com/c/mffUmPMT/71-s4-22-existing-inventory-details-%E2%86%92-audited-edit-with-history-intact
- Lead: Ethan
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-20

- [ ] Allow authorized staff to edit permitted descriptive fields through an item detail form with current-version checking.
- [ ] Do not permit arbitrary edits to stock buckets through the metadata form; use guarded stock operations instead.
- [ ] Preserve historical booking snapshots; reject incompatible unit/type/return-policy changes while referenced records exist.
- [ ] Validation, stale edits, cancellation and reload show correct saved data; no destructive delete is offered for referenced items.

#### S4-23 | Stock adjustment → confirmed audited balance change

- Card: https://trello.com/c/AE3XL5ec/38-s4-23-stock-adjustment-%E2%86%92-confirmed-audited-balance-change
- Lead: Ethan
- Current board state: Done [4]
- Dependencies: S4-09, S4-20

- [ ] Use Figma B1–B7: select item, enter increase/decrease and reason, preview exact before/after balances, then confirm.
- [ ] Remove only eligible available stock; reserved/checked-out balances cannot be silently removed and all buckets remain nonnegative.
- [ ] Save stock and audit movement atomically with actor/reason/operation key; stale balances prompt refreshed review.
- [ ] Exercise excessive removal, fractional-piece input, concurrent adjustment and replay; success persists after reload.

#### S4-24 | Inventory marked rationed → visible enforceable quantity policy

- Card: https://trello.com/c/b4ENAC1N/72-s4-24-inventory-marked-rationed-%E2%86%92-visible-enforceable-quantity-policy
- Lead: Ethan
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-09, S4-20

- [ ] Staff can enable/disable rationing and set an optional per-request cap in the item's unit, plus a student-visible explanation.
- [ ] Show Rationed separately from low/out-of-stock in inventory, booking chooser and allocation review.
- [ ] Enforce a configured cap in submission, pending edits and allocation RPCs; reject malformed caps and fractional-piece limits.
- [ ] Do not silently modify existing approved allocations when policy changes; record changes and require revalidation of new/edited Pending requests.

Board context (may contain historical wording):

No hard-coded ethanol 100 mL rule: Figma quantities are examples. This slice defines a per-request limit, not an unrequested per-semester quota.

#### S4-25 | Inventory item retired → new selection blocked, history retained

- Card: https://trello.com/c/HiFFwsJK/50-s4-25-inventory-item-retired-%E2%86%92-new-selection-blocked-history-retained
- Lead: Ethan
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-20, S4-22

- [ ] Staff retire/reactivate an item with reason and version validation; preserve its identity and previous records.
- [ ] Hide inactive items from new student selection and reject stale submissions containing them.
- [ ] Existing reservations, loans, returns and audit history remain visible and operable; retirement is not a stock write-off.
- [ ] Reactivation restores only eligible available quantities; show a confirmation and saved result after reload.

#### S4-26 | Borrowed equipment → return request awaiting inspection

- Card: https://trello.com/c/vO9N9el0/41-s4-26-borrowed-equipment-%E2%86%92-return-request-awaiting-inspection
- Lead: Iven
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-09, S4-13, S4-18

- [ ] From an owned claimed booking, select outstanding reusable quantities and optionally report condition/notes.
- [ ] Create a durable return reference and awaiting-inspection state without adding available stock.
- [ ] Reject foreign/consumed/unissued/already-settled lines and quantities already committed to another active return request.
- [ ] Retries do not create duplicate return requests; errors preserve input and staff can find the saved request.

#### S4-27 | Received return → staff-verified good and damaged quantities

- Card: https://trello.com/c/rxfJwKoZ/42-s4-27-received-return-%E2%86%92-staff-verified-good-and-damaged-quantities
- Lead: Marc
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-09, S4-26

- [ ] Use the approved Records/Returns shell and inspection dialog; show expected, good received, damaged received and not received per equipment line.
- [ ] Only staff verification changes stock: good pieces become available, physically received damaged pieces enter unusable stock with condition notes.
- [ ] Save inspection, actor/time, actual balances and ledger atomically with a confirmation preview; student reports alone are never authoritative.
- [ ] Reject excess quantities, stale/repeated inspection and concurrent saves; show persisted inspection to student and staff after reload.

Board context (may contain historical wording):

Quantities are authoritative: 1 good + 1 damaged settles two physically received pieces while making only one borrowable. Not received remains outstanding; no automatic loss write-off.

#### S4-28 | Partial return → remaining equipment stays outstanding

- Card: https://trello.com/c/mVFWNBEo/73-s4-28-partial-return-%E2%86%92-remaining-equipment-stays-outstanding
- Lead: Marc
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-27

- [ ] Inspect only the quantity physically received, keep the rest outstanding and show partial-return status and remaining count.
- [ ] A loan with 1 of 2 beakers received must remain open; one good piece increases available by one only.
- [ ] Allow a later return request/inspection for the outstanding quantity without reprocessing the first inspection.
- [ ] Overdue applies only to overdue outstanding returnable quantities; partial/concurrent/repeated inspection cannot close or replenish twice.

#### S4-29 | Damaged item → repaired available stock or recorded disposal

- Card: https://trello.com/c/1lKXNHkF/74-s4-29-damaged-item-%E2%86%92-repaired-available-stock-or-recorded-disposal
- Lead: Ethan
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-27, S4-20

- [ ] Admin inventory shows damage incidents with quantity, source return, notes and unresolved balance.
- [ ] Staff record a repair, inspection and reason before moving only verified repaired quantity from unusable to available.
- [ ] An authorized disposal instead removes the unusable quantity with an immutable disposition/ledger record; it does not become available.
- [ ] Reject over-resolution, concurrent repair/disposal and repeated operations; retain original damaged condition history.

#### S4-30 | Not received item → missing investigation or authorized loss resolution

- Card: https://trello.com/c/RhEE9wWq/75-s4-30-not-received-item-%E2%86%92-missing-investigation-or-authorized-loss-resolution
- Lead: JD
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-27, S4-28

- [ ] Keep Not received as an outstanding loan balance; staff can flag Missing with notes without claiming it was physically returned.
- [ ] If the item is found, process its actual good/damaged return and clear only that quantity's outstanding balance.
- [ ] Only admin can confirm a loss write-off with a required reason and audited actor/time; reduce checked-out/total without increasing available.
- [ ] Do not auto-write-off at a due date, equate missing with damaged, or add unrequested fines; prevent loan closure while unresolved quantities remain.

Board context (may contain historical wording):

Recommended missing-item policy, distinct from confirmed damaged receipts. Administrative loss resolution is an explicit operation, not a student condition choice.

#### S4-31 | Issued chemical → recorded usage and discarded remainder

- Card: https://trello.com/c/i8jDqHjI/76-s4-31-issued-chemical-%E2%86%92-recorded-usage-and-discarded-remainder
- Lead: Iven
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-09, S4-18

- [ ] Chemicals are already consumed/deducted on physical issue; no chemical return request or available-stock credit is generated.
- [ ] When recording usage, staff capture issued quantity, used amount and discarded remainder with the original unit/precision and notes.
- [ ] Validate used plus discarded equals the issued quantity being reconciled; do not assume missing measurements are zero or invent a measurement.
- [ ] Repeated reconciliation is safe and correction history remains auditable; chemicals-only requests do not wait for a physical equipment return.

Board context (may contain historical wording):

Latest decision supersedes Figma/older consumable_reconcile behavior that could imply restocking. This is disposal accounting only, not a chemical-handling instruction.

#### S4-32 | Past-due outstanding equipment → derived overdue state

- Card: https://trello.com/c/OREjfFhP/43-s4-32-past-due-outstanding-equipment-%E2%86%92-derived-overdue-state
- Lead: Iven
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-04, S4-18, S4-28

- [ ] Derive overdue using Asia/Manila due dates and outstanding reusable quantities rather than overwriting the request's lifecycle state.
- [ ] Exclude Pending/denied/unclaimed bookings and issued consumables; show exact due date and readable overdue information.
- [ ] Partial returns keep only outstanding quantities overdue; complete inspected returns or authorized final resolution clear them.
- [ ] Verify midnight boundaries, refresh and repeated evaluation without extra stock movements.

#### S4-33 | Staff records opens → searchable current and historical audit details

- Card: https://trello.com/c/WaCOKaCu/77-s4-33-staff-records-opens-%E2%86%92-searchable-current-and-historical-audit-details
- Lead: Ethan
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-09, S4-10

- [ ] Implement Figma Admin records with server-side student/item/reference search, status/condition/date filters and stable bounded pagination.
- [ ] Include current/past bookings, pickup, partial/final returns, damage/missing outcomes and links to authorized detailed history.
- [ ] Show actor/time and original snapshots; unreviewed requests are not labelled approved and self-reported conditions are not labelled staff verified.
- [ ] Exercise empty/error/loading/deep-link/access-denied states; calendar and export actions stay deferred.

#### S4-34 | Staff toggles duty → saved recipient eligibility

- Card: https://trello.com/c/owker7P2/78-s4-34-staff-toggles-duty-%E2%86%92-saved-recipient-eligibility
- Lead: Marc
- Current board state: Done [4]
- Dependencies: S4-09, S4-10

- [ ] Add a clear On duty/Off duty toggle for active verified admin/lab_aid accounts using the existing is_on_duty profile field.
- [ ] The guarded operation lets a staff member change only their own duty flag, not role/activation/other users; students and inactive accounts are denied.
- [ ] Default new accounts to Off duty, persist actor/time and show saved state after refresh and in the shared staff header.
- [ ] Duty controls staff-alert recipients, not access permissions. Switching On duty triggers backend claiming/dispatch of waiting unassigned alerts; signing in alone must not silently opt someone in.

Board context (may contain historical wording):

User-approved recipient basis for new-booking and return alerts. No ordinary registration can create a staff role.

#### S4-35 | Saved notification event → Brevo delivery with retry evidence

- Card: https://trello.com/c/S73ti25l/79-s4-35-saved-notification-event-%E2%86%92-brevo-delivery-with-retry-evidence
- Lead: JD
- Current board state: In Progress [4]
- Dependencies: S4-09

- [ ] Implement server-only Brevo HTTP API integration with verified sender configuration and environment examples; never expose credentials in React.
- [ ] Create durable post-commit outbox events and unique per-event/recipient delivery records; enqueue failures cannot silently lose committed booking events.
- [ ] Track queued/provider-accepted/delivered/failed states as supported; API acceptance alone is not proof of inbox delivery and retries must not rerun stock decisions.
- [ ] Use a persistent scheduled/triggered dispatcher that works with sleeping hosting, bounded retries and an unresolved/sending state for uncertain delivery; do not promise exactly-once mail if provider acceptance is ambiguous.

Board context (may contain historical wording):

Provider: Brevo. Free allowance last checked 2026-11-21: 300 sends/day; setup https://developers.brevo.com/docs/send-a-transactional-email . Test with explicit test recipients; do not send real lab alerts while implementing.

#### S4-36 | Committed approval or denial → student decision notification

- Card: https://trello.com/c/ZfCSPYWz/46-s4-36-committed-approval-or-denial-%E2%86%92-student-decision-notification
- Lead: JD
- Current board state: Review & Test [4]
- Dependencies: S4-15, S4-16, S4-35

- [ ] Only a committed decision queues mail to the request owner's verified address with reference and actual allocations or reason.
- [ ] Do not call approval a pickup-ready confirmation; include a secure link to owned request details.
- [ ] Replay of a decision does not enqueue another event; failure stays visible/retryable without undoing the decision.
- [ ] Verify content, access to linked details and a controlled real-mailbox delivery separately from mocked provider tests.

#### S4-37 | New Ready transition → student pickup notification

- Card: https://trello.com/c/hS2TyfhB/47-s4-37-new-ready-transition-%E2%86%92-student-pickup-notification
- Lead: JD
- Current board state: Review & Test [4]
- Dependencies: S4-17, S4-35

- [ ] Queue a separate ready-for-pickup event only after the Ready transition commits.
- [ ] Send the owner the request reference, prepared allocations and configured collection instructions, linking to their request.
- [ ] Repeated readiness actions cannot enqueue duplicate event records or reserve stock again.
- [ ] Show delivery/failure independently of the saved Ready state; validate the actual template and retry behavior.

#### S4-38 | New booking or return → eligible on-duty staff alert

- Card: https://trello.com/c/p7xqUF7o/48-s4-38-new-booking-or-return-%E2%86%92-eligible-on-duty-staff-alert
- Lead: JD
- Current board state: Review & Test [4]
- Dependencies: S4-26, S4-34, S4-35

- [ ] Committed new bookings and return requests create durable alert events with correct references and secure links; current active verified on-duty admin/lab_aid accounts are eligible.
- [ ] If nobody is eligible, retain the alert as queued/unassigned. Do not send to off-duty staff and do not drop the event.
- [ ] When a staff member switches On duty, atomically claim waiting unassigned alerts for that account and trigger Brevo dispatch; simultaneous duty toggles cannot claim/send the same waiting alert twice.
- [ ] Persist recipient, claim/send attempts and delivery state. Release/reassign unsent claims if eligibility changes or a worker fails; failed sends remain retryable without repeating a booking/stock operation.

Board context (may contain historical wording):

Reuse the existing return-alert card and extend it to the user-confirmed new-booking requirement. Keep private record details out of unauthenticated links. User-confirmed fallback: alerts wait until a staff member becomes available, then go to that staff member. Existing eligible recipients for new events may each get one delivery; a previously unassigned event is assigned to one newly available staff member, not broadcast again to every later duty toggle.

#### S4-39 | Clean checkout → repeatable tests and release checks

- Card: https://trello.com/c/j3lqSGJt/80-s4-39-clean-checkout-%E2%86%92-repeatable-tests-and-release-checks
- Lead: Ethan
- Current board state: Review & Test [4]
- Dependencies: None; refine contract before implementation

- [ ] Add a client test script and CI for backend/frontend tests, lint and production build; document reproducible commands and environment needs.
- [ ] Add meaningful browser flows for account switching, expired sessions, empty inventory, lost responses/tab reopen, stale reviews and complete lifecycle actions.
- [ ] Run database permission/concurrency/stock-accounting checks with disposable data or rolled-back fixtures; record what was actually tested.
- [ ] Mocked email/browser/API checks do not substitute for a controlled deployed end-to-end check; failure output identifies the tested commit and needed correction.

#### S4-40 | Production URL → working API, auth links and safe deployment

- Card: https://trello.com/c/h0o7wxlE/81-s4-40-production-url-%E2%86%92-working-api-auth-links-and-safe-deployment
- Lead: JD
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-10, S4-11, S4-35, S4-39

- [ ] Deploy the agreed free-hosting layout with Supabase retained; record provider, setup and limitations rather than treating a suggested host as already configured.
- [ ] Wire production /api requests, CORS/origin settings and React deep-link fallback; Vite's development proxy is not a production backend.
- [ ] Configure Supabase Site/confirmation/recovery URLs and custom Auth SMTP separately from Brevo business-status emails; verify a real UP mailbox.
- [ ] Check health, secrets, persistent data, request timeout/cold-start behavior and durable notification dispatch; update neutral setup/deployment documentation.

Board context (may contain historical wording):

Suggested host remains Render for Express/React or separate static hosting; final topology can be selected during implementation. Keep the code freeze until explicitly resumed. Render Free sleeping and SMTP-port limits must be considered.

#### S4-41 | Final student-to-staff workflow → accepted Sprint 4 release

- Card: https://trello.com/c/C0kEPDbG/35-s4-41-final-student-to-staff-workflow-%E2%86%92-accepted-sprint-4-release
- Lead: Ethan
- Current board state: Current Sprint [4] — To Do
- Dependencies: S4-07, S4-39, S4-40

- [ ] On the integrated deployed commit: register/verify/login, browse good stock, submit once, edit while Pending, staff allocate/approve/prepare, and confirm actual pickup.
- [ ] Verify student history and staff records, partial return stays open, final good/damaged inspection, repair/missing resolution and chemical-disposal accounting.
- [ ] Verify on-duty routing of booking/return alerts and student decision/ready emails with controlled recipients; refresh both accounts to prove persisted state.
- [ ] Record accepted card IDs, evidence, remaining limits, stakeholder feedback and retrospective; optional next-semester features and deferred images must not be presented as shipped.

Board context (may contain historical wording):

Carryover integration-review card retained with its original URL/members. Final acceptance spans all completed feature cards; no historical wireframe or old Done label proves the new release.

## 20. Updating this handoff

When work is merged, update the baseline commit, current routes/schema/contracts, relevant card status and verification evidence. Preserve a distinction between a planned change, an implemented branch, a merged feature and a deployed acceptance result. Add unresolved questions explicitly. Keep credentials and individual test-recipient details out of this file. If a newer developer request contradicts this snapshot, follow that request and record the changed decision.
