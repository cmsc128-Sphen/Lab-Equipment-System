# Staff pickup confirmation and recovery

The pickup consumer on `feat/s4-18-ready-booking` now uses the committed S4-08/
S4-09 backend from `feat/s4-09`. Keep one pickup route and its shared lifecycle
handler; do not register a second controller for the same endpoint.

## Payload

Only positively approved lines are included. An approved line handed over with
zero actual quantity is still included as zero, so its entire allocation is
released. A requested line with zero approval is omitted. At least one approved
line must actually be issued. Piece quantities are whole; measured quantities
have at most two decimal places and are converted to integer hundredths once.
Reduced handovers require notes both in the form and in the guarded database RPC.

## Safe recovery

The UI prepares one immutable intent with the original request ID, version,
quantities, notes and operation ID. Before sending, it writes that intent to
account-scoped browser storage. If storage cannot save it, nothing is sent.
`bookingClient.pickup(intent)` sends that saved payload and never generates a key.

Unresolved attempts appear in **Unconfirmed pickups**, independent of the current
queue page/filter or booking status. **Check pickup status** replays the original
operation, even after the server has changed the booking from Ready to Claimed.
Unknown results and expired sessions keep the original intent. **Sign in again**
retains it for its original account; other accounts cannot see it in the UI.

While a selected booking has an unresolved pickup, its quantity/note fields and
other decisions are blocked. Distinct per-operation storage entries prevent two
tabs from overwriting each other's recovery copies. The database still arbitrates
concurrent attempts; browser storage is not an authorization or concurrency lock.

A validated matching receipt clears only that operation's saved entry. Receipt
matching includes request/operation IDs, timestamp, status and replay flag. A
failed browser cleanup leaves a safe repeatable check. Discarding a saved check
requires explicit confirmation and does not cancel or reverse a committed pickup.

## Database choice

Use `20261203021135_lifecycle_inspection_and_resolutions.sql` and
`20261203021137_rationing_and_submission_limits.sql` from S4-09. They preserve
the shared completion rules, reduced-handover notes and cross-domain operation
guards. The duplicate, explicitly undeployed
`20261203090000_pickup_completion_status.sql` was removed so it cannot overwrite
those guards later. No additional migration was created for this pickup fix.

Both S4-09 migrations were applied to hosted Supabase on 2026-12-03. Hosted
lifecycle and quota/rationing regressions passed with fixtures rolled back;
existing application data was preserved. The removed duplicate was not deployed.
Reconcile all already-deployed migration history before CLI deployment, including
the S4-01 migration if it is missing from the integrated branch. Follow
[S4-08/S4-09 deployment notes](s4-08-09-implementation.md).

## Regression coverage

- Payload filtering, exact precision, reduced notes and all-zero rejection.
- Stable saved key/version/body after lost response and an expired-session retry.
- No request if the recovery copy cannot be saved; malformed receipts cannot
  clear the intent.
- Reload recovery after the booking becomes Claimed, rapid double clicks,
  account switching and isolated operation records.
- SQL guards reject reduced handover without notes and pickup with an inventory
  operation's key, preventing a later migration from silently removing the checks.

Browser Auth/API responses are controlled; these checks do not establish hosted
JWT acceptance or physical handover. Native PostgreSQL concurrency checks remain
available through `npm run test:concurrency`.
