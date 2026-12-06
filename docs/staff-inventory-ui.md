# Staff inventory and remaining Sprint 4 UI

Implemented locally on `feat/inventory-redesign`, based on `1c736b7`. These changes
are not automatically published to the hosted website or integrated into main2.

## Inventory journey

The complete Figma prototype is the visual reference: N00–N04, N05/N07,
N09/N10 and N12–N15. The inventory page is table-only. An item name opens one
details modal; Edit details opens the populated editor, Review changes shows the
proposed values, and Save returns to fresh details. Search, filters and page are
retained. Code/type/unit/category are read-only. Stock adjustments remain their
own direct table action and also appear in details. Existing Add item and Adjust
stock flows use the same native dialog shell, with focus containment, Escape,
backdrop handling and a bounded scroll area on small displays.

- **S4-22:** metadata review flow and paginated inventory history with actor,
  time, reason and readable before/after fields.
- **S4-24:** enable/disable rationing, optional per-booking cap and policy note,
  required audit reason, preview, save, and exact-operation recovery. Rationing is
  shown separately from availability in staff inventory, student inventory,
  booking selection/quantity editing and staff booking review. The database
  remains authoritative; earlier approved allocations are not rewritten.
- **S4-25:** retire/reactivate with reason and preview; no deletion, loss of
  booking history or implicit change to damaged/borrowed balances.
- **S4-29:** choose a specific damage incident and resolve a partial quantity by
  verified repair or disposal. The write uses both incident and item versions.
  Repair credits available stock; disposal removes unusable/total without
  availability credit. Aggregate damaged stock cannot be repaired directly.

Management recovery is account/item scoped in local storage. The original
operation/payload/version is persisted before sending. Unknown outcomes lock
the intent and offer a deliberate check after closing/reloading. No automatic
mutation retry or new operation ID is created for a lost response. A definitive
version/quantity rejection requires refreshing before a new reviewed change.

## Other UI cards

- **S4-31:** staff record details show chemical usage and immutable revision
  history. Admins can review and save a correction using the **usage version**,
  not the booking version. Used + discarded must equal actual issued quantity.
  Correction does not restock chemicals. Exact recovery survives reload/account
  switching. Lab aides and historical snapshots have no correction control.
- **S4-32:** Home totals sum outstanding reusable fulfillment pieces across
  `claimed` and `return_pending`. Chemicals, settled units and unissued requests
  are excluded. Due dates use Asia/Manila; overdue remains a derived indicator.
- **S4-33:** records support a separate condition filter before parent paging:
  good returned, damaged returned, outstanding, missing investigation and loss
  resolved. Child items remain complete. Staff details include damage origins,
  repair/disposal reasons/actors/times and chemical revisions. Snapshot reads
  apply their cutoff before loading condition events. Existing missing/loss
  history remains in its dedicated section.

## API additions

| Read | Purpose |
| --- | --- |
| `GET /api/admin/inventory/:id/damage?page=1&limit=20` | Bounded incidents with unresolved quantity, precise version, source RET/request and inspection notes |
| `GET /api/admin/records/:id/conditions?at=<optional ISO timestamp>` | Bounded staff damage, repair/disposal and chemical revision history, with as-of filtering |
| `GET /api/admin/records?condition=damaged&...` | Condition filtering on requests before pagination |

All reads use the authenticated user's Supabase client and staff route guards.
Incomplete child/source reads fail closed. Histories show a truncation notice
when their latest-50 window is exceeded; displayed event lists do not pretend to
be complete unbounded exports. No new tables, migrations, service-role reads or
write RPCs are introduced. The existing inventory metadata/auditing migrations
must already be applied before exercising their associated features.

## Verification boundary

On 2026-12-06, `npm.cmd run check` passed: 136 client, 144 server, 40 isolated
database, 5 hosting unit tests, the real local workerd routing check, lint/build,
and all 63 Edge browser scenarios. An additional ration-cap validation test was
then added; the 38-test focused client/API run passed. Final lint/build also
cover the recovery-state refresh and readable audit-field refinements.

Browser fixtures make no external calls or email sends. API tests use the real
Supabase query builder with mocked HTTP; SQL tests run in isolated PostgreSQL.
Responsive screenshots cover 1440, 1920 and 390 px inventory details. These are
local code/behavior checks, not hosted ordinary-account acceptance or proof of
new migration deployment. Keep these cards in Review & Test pending teammate
review, integration and hosted acceptance under S4-40/41.

The database regression fixture for missing equipment now explicitly orders its
two synthetic incidents. Transaction `now()` gave both the same timestamp, so
its assertion about the earliest found incident could otherwise depend on random
UUID ordering. Production missing/loss behavior was not changed by that fix.
