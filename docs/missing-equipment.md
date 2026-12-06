# Missing equipment and loss resolution (S4-30)

Process returns now includes an investigation section below the physical return
and chemical forms. The workflow deliberately separates three actions:

1. **Not received:** a calculated outstanding balance. No investigation or loss
   is created just because a due date passes or a return is partial.
2. **Missing flag:** active admin/lab-aid staff enter a quantity and line notes,
   review the preview, and save an investigation. Stock stays checked out and the
   loan stays outstanding. Already unresolved flagged quantities cannot be
   flagged a second time.
3. **Loss resolution:** only an active administrator can enter a quantity against
   a specific incident, provide a reason, review the stock consequence, and
   confirm. This reduces checked-out and total stock, never available stock.

Found equipment goes through the existing Good / Damaged handover form. Its
transaction settles matching unresolved incidents automatically. Do not create
a separate found-item mutation or both return and write off the same quantity.

## Read contract

`GET /api/admin/bookings/:id/missing` is available to admin/lab-aid staff.
`GET /api/bookings/:id/missing` is available to the student owner. The underlying
guarded `get_booking_missing` RPC independently enforces current activation,
verification and role/ownership, including direct Data API calls. A foreign owner
gets the same not-found result as an absent booking. No profile/table grants
were broadened; students see the actor label `Lab staff` instead of staff names.

Query parameters are `page` (1–10000), `limit` (1–20), and optional `at` (an
as-of timestamp). The UI requests 20 incidents per page. The response contains:

- `requestId`, `reference`, the exact `updatedAt` booking version, `at`, `page`,
  `limit`, and total incident count;
- `balances`: unresolved flagged quantities aggregated across **all** incident
  pages, grouped by request-item ID;
- `incidents`: stable incident/request-item IDs, snapshot item name/unit,
  flagged/found/loss/unresolved quantities, actor label, time and notes;
- each incident's latest 20 immutable resolutions, with outcome
  (`good`, `damaged`, `loss`), quantity, actor, time and reason, plus an exact
  `resolutionCount`. The UI labels truncated resolution history explicitly.

As-of reads rebuild found/loss quantities from resolutions at or before the
cutoff. Staff checkout/return snapshots do not acquire later investigation or
loss events. The read locks the booking against lifecycle writers before
assembling its version and balances. A version mismatch blocks new investigation
saves until the parent booking is refreshed. All quantities remain integer
hundredths; equipment `pcs` must be whole units.

## Save and recovery contracts

Existing RPCs and POST routes are reused:

```text
POST /api/admin/bookings/:id/missing
{ operationId, expectedUpdatedAt,
  items: [{ requestItemId, quantity, notes }], notes }

POST /api/admin/bookings/:id/loss
{ operationId, expectedUpdatedAt,
  items: [{ missingIncidentId, quantity }], reason }
```

Both previews persist the exact intent before sending through the shared
account-scoped return-operation recovery storage. Unknown responses retain the
original operation ID, payload and microsecond version through reload/sign-in;
checking replays the same operation. A later permission denial cannot disprove
an earlier committed save, so it also retains these new operation kinds.
Confirmed stale/quantity/state rejections require a deliberate refresh.

The existing SQL transaction serializes flag/found/loss changes against the
booking, fulfillment and stock. Normal physical handovers remain available if
the separate investigation read service is unavailable.

## Migration and release boundary

The new read RPC is in
`supabase/migrations/20261205215427_missing_equipment_read_contract.sql`.
There are no new tables or replacements of the existing write functions.
This migration has been tested in disposable databases, **not applied to hosted
Supabase in this change**. The earlier guarded-item-details and inventory-audit
migrations were still pending at the last hosted check; inspect migration
history and deploy unapplied migrations in filename order. Never replay the
baseline or reseed a populated project.

Work is on `feat/s4-30`, based on `2154eb1`, and needs commit/PR integration,
teammate review, migration deployment and real-session acceptance before Done.

## Verification

- Client builders cover whole quantities, outstanding minus existing flags,
  reasons, exact microseconds, account scoping, lost responses and replay.
- Express tests cover bounded reads, owner/staff route separation, safe failures,
  original write receipts and administrator-only loss.
- Isolated SQL exercises aide flags, duplicate replay, overflagging, stale keys,
  found returns, excessive/admin loss, stock invariants, owner/foreign/inactive
  reads and anonymous permission denial.
- Browser fixtures exercise flag → lost response → reload → exact replay →
  administrator preview/loss → staff record and student history, plus stale
  blocking and absence of loss controls for lab aides. Desktop/mobile screenshots
  are inspected; API/Auth remain controlled fixtures.
- The separate-session PostgreSQL concurrency harness already covers competing
  found-return and loss writers; either winner is valid and must own the single
  stock outcome.
