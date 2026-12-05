# Pickup and return foundation (S4-09, first slice)

> **Return workflow correction — 2026-12-04:** Students physically hand equipment to staff; they do not submit a return report. Use [Staff-recorded returns](staff-recorded-returns.md) for the current API, permissions and card scope. Student-return sections below describe the retired design and must not be implemented. Existing historical data is preserved.


For the selected follow-up implementation decisions, exact adapter contracts,
ownership and acceptance gates, see [S4-09 team handoff](s4-09-team-handoff.md).
This document describes the existing first-slice interfaces; the handoff clearly
labels the new operations still to implement.

The follow-up shared write adapters and database operations are implemented,
and both follow-up migrations were deployed to hosted Supabase on 2026-12-03;
see [S4-08/S4-09 implementation status](s4-08-09-implementation.md).
The first-slice description below is historical where it says inspection or
HTTP mutations are unavailable. Feature UI/read integration remains separate.

## Implemented boundary

The additive migration `20261201113722_pickup_return_foundation.sql` adds guarded
pickup and student return-submission RPCs, fulfillment balances, return headers
and lines, inspection structure, immutable operation receipts and return outbox
production. It does not reset inventory or rewrite the booking tables.

These are database operations. There are no new Express routes or pages in this
slice. S4-18 supplies the pickup UI/API, S4-26 supplies the student return UI/API,
and S4-27/28 supply staff inspection and physical stock reconciliation. The
inspection tables are available, but no inspection mutation is exposed yet.
S4-09 remains open for inspection mutations, condition/repair/loss/rationing
contracts and their integration checks.

## Tables and quantities

| Table | Responsibility |
| --- | --- |
| `request_fulfillments` | One row per approved booking line at pickup: allocation snapshot, actual issued quantity, returned good/damaged, authorized loss and derived outstanding quantity |
| `return_requests` | A separate `RET-<sequence>` reference for each partial return report, with owner, notes and inspection state |
| `return_request_items` | Reported quantities and optional student condition; references the original fulfillment and booking |
| `return_inspections` | Staff actor, time, notes and operation ID; one finalized inspection per return submission |
| `return_inspection_items` | Good, damaged and not-received quantities which must sum to the reported quantity |
| `lifecycle_operations` | Immutable normalized intent and saved result, unique per actor and operation ID |

Quantities remain safe integer hundredths: `300` means 3 pieces; `12550` means
125.50 mL. Whole-piece rules come from the saved unit. The original `request_items`
requested/approved snapshots are retained; actual issued quantities are separate.

For reusable equipment:

```
outstanding = issued - returned_good - returned_damaged - authorized_loss
available_to_report = outstanding - quantities_in_awaiting_inspection_returns
```

A student report does not change either physical stock or outstanding quantities.
A damaged report is an unverified statement, not an inventory adjustment. Good
and damaged counters will change only through the future guarded inspection RPC.
Not received remains outstanding; only the future admin-only loss operation may
write it off. An owner cannot mark an item Missing to erase a loan balance.

The existing `items.unusable` bucket remains the aggregate physically damaged
stock bucket. Separate incident/repair/disposal records still need their later
contract. Healthy units of the same item remain available to students.

## Pickup: `checkout_booking`

Staff roles: verified, active `admin` or `lab_aid`. The caller uses their normal
user-scoped Supabase client; no browser service key is needed or permitted.

```json
{
  "p_request_id": "booking-uuid",
  "p_operation_id": "persisted-operation-uuid",
  "p_expected_updated_at": "exact-booking-updated_at",
  "p_items": [
    { "requestItemId": "booking-line-uuid", "quantity": 300 }
  ],
  "p_notes": "Verified physical pickup"
}
```

Only a Ready booking may be issued. Supply every positive approved line exactly
once, including quantity zero when that allocation is not handed over. At least
one line must actually be issued; a completely unclaimed booking belongs to the
cancellation/release workflow. Issued quantities cannot exceed approved quantities.

The request is locked/version-checked; item locks use stable item-ID order. For an
approved amount `A` and actual issue `I`:

- Reusable equipment: reserved decreases by `A`, available increases by `A-I`,
  checked-out increases by `I`, total is unchanged.
- Chemicals and other nonreturnable lines: reserved decreases by `A`, available
  increases by `A-I`, total decreases by `I`, checked-out is unchanged.

One append-only stock movement per line records the combined release/issue delta.
The booking becomes `claimed`, retaining its ID/reference. Chemical-only bookings
remain claimed until the future usage/disposal reconciliation settles them; zero
reusable outstanding does not itself claim that usage has been reconciled.
No existing Ready booking is automatically issued by applying this migration.

The RPC returns a database result object, not an HTTP envelope:

```json
{
  "requestId": "booking-uuid",
  "reference": "REQ-original",
  "status": "claimed",
  "operationId": "persisted-operation-uuid",
  "updatedAt": "saved-booking-updated_at",
  "replayed": false
}
```

## Return report: `submit_return_request`

Only the active verified student who owns the booking may submit. Accepted
booking states are `claimed` and `return_pending`. Chemicals/nonreturnable lines,
foreign/unissued lines, zero quantities, excess/overlapping active reports and
fractional pieces are rejected.

```json
{
  "p_request_id": "booking-uuid",
  "p_operation_id": "persisted-operation-uuid",
  "p_expected_updated_at": "exact-booking-updated_at",
  "p_items": [
    { "requestItemId": "booking-line-uuid", "quantity": 100, "condition": "damaged" }
  ],
  "p_notes": "Optional student notes"
}
```

`condition` defaults to `unspecified`; accepted values are `unspecified`, `good`
and `damaged`. It is a report, not staff inspection. Notes are at most 2,000
characters. Each distinct later partial return gets a new operation ID and return
reference. The same submitted operation retains its original reference on replay.

The request and relevant fulfillments are locked. Available-to-report checks and
return inserts happen in one transaction. The parent booking becomes
`return_pending`; no stock bucket, stock ledger or physical outstanding counter
changes. The result contains:

```json
{
  "requestId": "booking-uuid",
  "returnId": "return-submission-uuid",
  "reference": "RET-123",
  "status": "awaiting_inspection",
  "operationId": "persisted-operation-uuid",
  "updatedAt": "saved-parent-booking-updated_at",
  "returnUpdatedAt": "saved-return-updated_at",
  "replayed": false
}
```

`updatedAt` is the parent booking version used for subsequent submissions.
`returnUpdatedAt` will be the version checked by the future inspection operation.
Return sequence gaps after rejected/rolled-back transactions are normal.

## Retry, access and HTTP adapter contracts

Generate and persist the operation ID and exact payload before the first send.
Identical retries return the original receipt with `replayed: true` before checking
its old version or now-changed lifecycle state. Saved receipts describe that
operation; refetch current booking/return state afterward. A changed payload with
the same actor/key is `LIFECYCLE_OPERATION_CONFLICT`. Other accounts cannot read
or replay someone else's operation receipt. Unknown outcomes never justify a new
operation key automatically.

All new public tables have RLS. Students read only rows belonging to their own
booking; active verified staff read the relevant operational rows. Only the
actor reads their operation receipts. Direct insert/update/delete grants are
revoked from browser roles; operation receipts and inspection observations are
append-only. Public RPCs are invokers forwarding to private definers which check
stored role, owner, version and state. Anonymous execution and direct access to
internal normalizers/event producers are revoked.

Agreed adapter names for later feature work (not implemented HTTP routes):

| Feature | Proposed route | RPC | Unknown-outcome code |
| --- | --- | --- | --- |
| S4-18 | `POST /api/admin/bookings/:id/pickup` | `checkout_booking` | `PICKUP_UNCERTAIN` |
| S4-26 | `POST /api/bookings/:id/returns` | `submit_return_request` | `RETURN_UNCERTAIN` |

For these new routes, use `{ok:true,result:<RPC result>}` and the existing
`{error:{code,message}}` error format. Pass `operationId`, `expectedUpdatedAt`,
`items` and optional `notes` unchanged to the corresponding `p_` arguments. Use
the user's token, validate response shape and never retry a mutation implicitly.

| Database error | Adapter status | Meaning |
| --- | --- | --- |
| `LIFECYCLE_FORBIDDEN` | 403 | Ineligible stored role/account |
| `LIFECYCLE_NOT_FOUND` | 404 | Missing or foreign-owned target |
| `LIFECYCLE_INVALID` | 400 | Invalid payload or incomplete approved-line list |
| `LIFECYCLE_QUANTITY` | 409 | Exceeds allocation/outstanding, wrong line or fractional pieces |
| `LIFECYCLE_STALE` | 409 | Refresh the saved booking before deliberate resubmission |
| `LIFECYCLE_STATE` | 409 | Booking is no longer in an eligible state |
| `LIFECYCLE_OPERATION_CONFLICT` | 409 | Same operation key used for different intent |
| Unknown database/network outcome | 503 | Preserve exact payload/key and check by replay |

The runtime RPC names/recovery metadata live in `server/contracts/mutations.js`.
The existing booking decision and inventory HTTP response formats do not change.

## Return alert handoff to S4-38

A saved report atomically enqueues `return.submitted`, using its return UUID as
`occurrence_id` and its parent booking as `request_id`. The schemaVersion-1
snapshot has `eventType`, `actorId`, `occurredAt`, `request: {id,reference}` and
`return: {id,reference,notes,items}`. Each item has `requestItemId`, `name`, `unit`,
`quantityScale`, `reported` and `condition`. The request and return references
are distinct; later partial returns must not reuse the booking UUID as their
occurrence ID.

Recipient eligibility and assignment use the existing shared staff-duty lock.
New events create deliveries for active verified on-duty staff, or one unassigned
queued delivery when nobody is eligible. Duty toggles can assign that waiting
row. Event/delivery failure rolls back the return report too. No automatic
backfill, SMTP call or real email occurs in this migration.

The unmerged S4-36–38 email branch still needs the return template, the Gmail
claim allowlist entry for `return.submitted`, and a link to the implemented staff
return page. Current dispatchers exclude this event type, so it remains queued.
Do not enable dispatch by pointing a real return alert at a placeholder page.

## Compatibility and verification

Local isolated Postgres checks cover real user-role RPC calls, stock conservation,
partial issue/chemical consumption, stale/wrong-role/foreign/overlapping reports,
whole-piece enforcement, exact replay and changed-intent rejection, RLS and
revoked writes, return-event identity and forced outbox rollback. Inspection
checks prove table constraints only; they do not prove a stock-reconciliation
operation exists.

The foundation was also tested in disposable databases with the Pending-edit
migration/tests from `lunele_branch` at `eb3e2bb` and notification SQL checks from
the email branch at `04d76c7`. Both migration orders for the Pending-edit and
lifecycle request-version triggers were tested; they use distinct function names
with the same monotonic timestamp behavior. No branches were merged to run those
checks. Recheck the integrated branch when their actual PRs merge.

The foundation migration was applied to the connected hosted project on
2026-12-02. Its automated SQL tests use PGlite with Auth stubs and do not establish
real multi-connection contention or inbox delivery. Deployment alone does not
establish integrated feature acceptance. No issued balance is inferred
for legacy manually Claimed bookings; reconcile those explicitly before allowing
returns. Existing historical bookings and stock are not seeded or reset.

Later inspection work must lock the parent request, return, fulfillments and
stock consistently; record actor/version/operation receipt; move only physically
received good/damaged quantities from checked-out to available/unusable; leave
not-received outstanding; close only when all reusable quantities and chemical
usage requirements are settled. Repair, authorized loss, rationing and usage
reconciliation remain separate guarded operations with their own migrations.


Security references: [Supabase row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security)
and [database function privileges](https://supabase.com/docs/guides/database/functions).
