# Sprint 4 verification — 5 December 2026

Tested source: `main2` at `2154eb17898b1afbf737485d82fdf7a6794a5ffc`.
The checkout was clean before testing. No application code or migrations were
changed or deployed during this verification.

## Local automated results

| Command | Result | Boundary |
| --- | --- | --- |
| `npm.cmd run check` with `PLAYWRIGHT_CHANNEL=msedge` | Passed: 128 client, 118 server, 38 database, 56 browser scenarios; lint and production build | Browser Auth/API are controlled fixtures; PGlite uses an Auth stand-in |
| `npm.cmd run test:concurrency` | Passed: eleven races in separate PostgreSQL 17 sessions | Disposable local Docker database; container removed |

The production build retains its existing large-bundle warning. Expected error
logs during rejection, lost-response and connection-reset scenarios are test
inputs, not unexpected failures. No new application failure was found.

The regression suites exercise durable booking/revision/return recovery,
non-JSON responses, expired-session UI, proxy interruption, owner/role guards,
approval/readiness/pickup, partial/final physical handover, chemical-only loans,
inventory editing/auditing and notification-worker failure handling.

## Hosted database results

The registration and staff-handover SQL fixtures were run against the configured
Supabase project in explicit transactions ending in `ROLLBACK`. Item/category
codes and registration IDs used a run-specific prefix; synthetic Auth IDs were
randomly generated, and statement/lock timeouts were bounded. No migration,
production grant, existing user or existing
inventory row was changed. These checks switch to the `authenticated` database
role and set a synthetic UID; they are **not** real HTTP/JWT browser sessions.

| Scenario | Result |
| --- | --- |
| Registration domain/field rejection, unverified competing claims, verified collision/recovery, captured identity, role escalation denial and anonymous restrictions | Passed using `database/tests/registration.sql` |
| Student submission -> approval -> Ready -> reduced actual pickup | Passed using `database/tests/staff-handovers.sql` |
| Student cannot record staff handover; legacy student submission RPC remains revoked | Passed |
| Partial good/damaged return, exact retry, stale second staff and excess-quantity rejection | Passed |
| Later handover, chemicals remaining open, used/discarded reconciliation and final closure | Passed |
| Owner can read own request, fulfillments and return records | Passed supplemental deployed-RLS assertions |
| Foreign student and inactive staff cannot read that protected lifecycle | Passed supplemental deployed-RLS assertions |
| Relevant public RPCs remain invokers and anonymous execution stays revoked | Passed metadata check |

Successful calls returned explicit pass markers after rollback. A post-test
query found zero retained run-prefixed items, categories, registration profiles
or matching registration Auth rows. No email was sent. PostgreSQL reference
sequences may advance despite a rolled-back test; no shared sequence was reset.

## Email transport

The configured Gmail transport's `verify()` completed successfully: connection
and authentication were accepted. No `sendMail` call, recipient or message was
supplied. Sender credentials/address and provider responses were not logged.

This proves current business-SMTP connectivity/authentication from this machine.
It does not prove inbox delivery, production-host SMTP connectivity, or Supabase
Auth confirmation/recovery mail, which is a separate configuration.

## Card results and remaining checks

| Card | Verified now | Still outstanding |
| --- | --- | --- |
| S4-05 | Local HTTP/proxy interruption, original payload/key recovery, non-JSON handling and actual saved status | Original historical ECONNRESET cause is unconfirmed; collect correlated logs if it recurs |
| S4-11 | Password/reset/expired-link/sign-out-failure browser scenarios | Real Supabase Auth recovery email, callback and subsequent login on production |
| S4-13 | Browser list/details/filters/account switching plus hosted owner/foreign/inactive RLS | Real browser JWT/session acceptance; future condition/revision integration belongs to its feature cards |
| S4-15 | Local tests and hosted approval/reservation path | Final real-account HTTP/browser flow and cross-view acceptance |
| S4-17 | Local tests and hosted approved-to-ready transition | Final real-account UI/event/inbox acceptance |
| S4-18 | Hosted reduced actual pickup and local browser/replay/concurrency coverage | Final real-account pickup/refresh and production deep-link acceptance |
| S4-26/27/28 | Hosted atomic, partial/later/final handovers, denial/replay/stale/excess rejection; local browser recovery and separate-session races | Final real staff browser/JWT acceptance and stakeholder workflow sign-off |
| S4-35/38 | Worker/template/duty tests and live Gmail SMTP authentication | Real inbox/recipient reassignment and interruption behavior on chosen production host |
| S4-39 | Full current suite and eleven concurrency races pass | Regressions for remaining implementations and final release evidence under S4-41 |

S4-01 also received fresh hosted rollback registration/recovery coverage. This
does not establish actual Auth confirmation/inbox behavior or concurrent
verified Auth sessions. No card is automatically marked Done by this report.

## Confirmed deployment gap

Hosted inspection found `record_booking_return` deployed, but both
`inventory_item_edits` and `inventory_audit_events` absent. The following local
migrations are still required, in order, under S4-40:

1. `20261205102721_guarded_inventory_details_edit.sql`
2. `20261205112200_inventory_operation_auditing.sql`

Their automated local checks pass. Hosted metadata editing, unified audit reads
and retirement/reactivation cannot be accepted until the migrations are applied
and ordinary-role requests are tested. This verification did not apply them.
