# S4-08 and S4-09 implementation status

> **Return workflow correction — 2026-12-04:** Students physically hand equipment to staff; they do not submit a return report. Use [Staff-recorded returns](staff-recorded-returns.md) for the current API, permissions and card scope. Student-return sections below describe the retired design and must not be implemented. Existing historical data is preserved.


Implemented on `feat/s4-09`; both migrations were applied to hosted Supabase on
2026-12-03. Hosted lifecycle and quota/rationing SQL regressions passed inside
rolled-back transactions. Existing application-table checksums were unchanged;
all four Auth accounts remain. No test fixtures or notification events persisted.
Feature-page integration and browser acceptance remain separate from this
shared backend verification.

The pickup branch now integrates this backend and connects its pickup UI with
persistent same-operation recovery. See [pickup confirmation](pickup-confirmation.md)
for the consumer fixes and removal of the duplicate, undeployed pickup migration.
The verification totals below describe the original backend implementation.

## Migrations

Both migrations below are deployed, with hosted history versions matching these
filenames after exact SQL comparison. Do not reapply them to the hosted project.
For a new environment, apply them after the earlier migrations. Never replace or
rerun the baseline schema against existing hosted data.

1. `20261203021135_lifecycle_inspection_and_resolutions.sql`: guarded inspection,
   damage incidents and repair/disposal, missing flags and admin loss resolution,
   chemical usage/revisions, item-scoped receipts, permissions and completion rules.
2. `20261203021137_rationing_and_submission_limits.sql`: item rationing policies,
   policy history, database submission quotas and guarded integrations with
   existing booking submission, edits, approval and return reporting.

Hosted verification confirmed RLS on all eight new public tables, no direct
client writes, authenticated-only public invoker RPCs, and revoked client/service
execution of internal core and quota helpers. Existing item rationing defaults
are disabled; quotas are 5 bookings/10 minutes and 30/24 hours, and 10 return
reports/10 minutes and 100/24 hours. Security advisors reported only intentional
no-policy private tables and the existing disabled leaked-password protection.
See [private-table advisory](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy)
and [password protection](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection).

The local branch may not yet include other already-deployed migrations, notably
S4-01's `20261202145849_verified_registration_claims.sql`. Integrate the deployed
migration history before using CLI push. Do not mark deployed migrations reverted
or repair history merely to bypass a branch mismatch. Existing registration/role
helpers are reused; these migrations do not replace them.

Deploy SQL before the matching server: inventory reads now select the new
rationing fields. Running this server against the old schema will make those
inventory reads fail until the migrations are applied. Then integrate the
feature consumers and verify the deployed roles, callbacks and data.

## S4-08: submission quotas

| Per authenticated student | Rolling 10 minutes | Rolling 24 hours |
| --- | --- | --- |
| New booking | 5 | 30 |
| New return report | 10 | 100 |

These are initial configurable defaults, not client constants. Trusted database
administration can change the rows in `les_private.submission_limits`; browser
and service-role table access are revoked. Short-window length is configurable
through `window_seconds`. The day limit is a rolling 24-hour window, not a reset
at midnight. Changing limits does not erase prior allowance history.

Limits count committed new submissions, including submissions later cancelled.
Rejected invalid requests and confirmed same-key replays do not consume another
allowance. Account/kind advisory locks serialize competing submissions. Quota
rejection rolls back the header, lines, return event and allowance together.
Direct Supabase RPC calls follow the same rule; renamed internal core functions
have no client execution grants.

Express booking and return endpoints translate the database rejection to HTTP
429, with `Retry-After` and:

```json
{
  "error": {
    "code": "SUBMISSION_RATE_LIMITED",
    "message": "You have reached the booking limit. Try again in 10 minute(s). Your entries are kept.",
    "kind": "booking",
    "retryAfterSeconds": 600,
    "resetAt": "2026-12-03T00:10:00+00:00"
  }
}
```

The backend owns the quota; Express does not maintain a second process-local
allowance that disagrees with direct RPC access or multiple server instances.
Unrecognized/malformed provider metadata stays an uncertain 503, not a fabricated
reset time. The student booking page retains its draft/key after a quota or
rationing rejection and permits correction/waiting. It never retries automatically.

This controls successful booking/return creation. It is not a claim of IP-level
DDoS protection, signup throttling, or a global rate limit on all read/invalid API
traffic; those are separate infrastructure/Auth controls.

## S4-09: guarded writes and storage

The routes and signatures selected in [the team handoff](s4-09-team-handoff.md)
are implemented for:

- Pickup and student return submission, reusing their existing RPC signatures.
- Inspection of every line of a return report, with good/damaged/not-received
  totals and required exception notes.
- Missing investigation flags and admin-only loss write-offs.
- Partial repair or disposal against a specific damage incident and both incident
  and catalog versions.
- Initial chemical usage and admin-only immutable corrections.
- Rationing, with audited policy changes and direct-RPC enforcement in student
  submission, Pending edits and staff approval.

Public RPCs are invokers; guarded definers remain private. Stored role, ownership,
state, quantities and exact versions are checked in the database. New tables
have RLS and no direct browser mutation grants. Read histories follow booking
ownership or staff eligibility; item-scoped receipts are actor-only.

Receipt keys are serialized and checked across the lifecycle and inventory
stores. Identical replays return the saved receipt; changed/cross-domain intent
is rejected. No new operation key is generated by the server on an unknown
outcome. Stock conservation and one aggregate ledger row per item/operation are
maintained. Chemical measurements never restock issued chemicals.

`return_pending` means a report awaits inspection. Otherwise a physically issued
booking stays `claimed` while reusable equipment or chemical accounting remains
unsettled; it becomes `closed` when all obligations are settled. Damaged receipts
settle their loan quantities while their separate inventory incidents remain
repairable. Missing flags do not erase balances. Already approved allocations
are not retroactively reduced by a new rationing cap.

## Remaining feature-owner integration

The shared mutations are available after deployment; these changes do not create
the pickup, return, repair, chemical or rationing UI. The feature owners still
need their page/service wiring, bounded queue/detail reads, persistent operation
drafts and visual/accessibility acceptance. See the handoff ownership table.

Records should be one booking per list row, with an item summary and a full
detail view. Paginate requests before loading their item lines. Keep item-level
storage, inspections and stock movements; do not flatten multiple requests into
an item-paginated list. Student My Requests follows the same grouping rule.

No new automatic email types or SMTP calls were added. Existing return.submitted
outbox production/duty assignment remains intact. Return-alert dispatch requires
its template/allowlist and a real staff return destination; a placeholder route
does not satisfy that integration.

## Verification

`npm run check` passed: 104 client tests, 97 server tests, 30 isolated database
test results, frontend lint/build and 32 Edge browser scenarios. The build retains
its existing large-bundle warning. Browser Auth/API responses are controlled;
they do not prove real Auth callback or email delivery.

`npm run test:concurrency` also passed seven real PostgreSQL 17 multi-session
cases: competing new quota keys, concurrent same-key booking replay, two
inspectors, repair versus disposal, loss versus a physical return, overlapping
return reports, and pickup versus cancellation. The final stock conservation
assertion passed. This runs a temporary Docker container with no host ports and
no container network; fixtures and database are removed afterward. It reads no
project env files and uses an isolated Auth schema stand-in, not real JWT sessions.

The ordinary check command stays Docker-free. The CI workflow runs the
concurrency command separately. Docker Desktop/Engine must be running locally;
the first concurrency run may pull `postgres:17-alpine` through Docker.

Before marking either whole card Done: merge/review the integrated PR, deploy
compatible migration history, validate hosted RLS/direct-RPC behavior with real
authorized accounts, and finish the relevant feature consumers/acceptance.
