# Inventory operation auditing

This work supports S4-20/21/22/23/24/25/29. The staff inventory UI reuses the
guarded lifecycle APIs documented here; it does not write inventory tables or
audit entries directly.

## Recorded operations

`inventory_audit_events` provides one append-only management history across
the existing source ledgers. It records the item ID/code, actor ID/name at the
time of change, action, operation ID, source row, reason, timestamp, unit,
quantity scale, relevant before/after fields, and operation-specific details.
The event timestamp is its capture time; `details.sourceCreatedAt` retains the
source row's timestamp, which may be the transaction start time.
All quantities remain integer hundredths; `100` means one displayed unit.

| Action | Trusted source | Before/after content |
| --- | --- | --- |
| `created` | Guarded item creation | Initial catalogue fields and stock, including zero-stock entries |
| `details_edited` | `inventory_item_edits` | Only changed descriptive fields |
| `stock_added`, `stock_removed`, `stock_changed` | `stock_movements` | Stock buckets; details include the original delta |
| `rationing_changed` | `inventory_policy_changes` | Rationed flag, cap and policy note |
| `repaired`, `disposed` | `damage_resolutions` | Stock buckets; details include incident ID and resolved quantity |
| `retired`, `reactivated` | Guarded catalogue-state command | Previous/new `isActive` |

The management history supplements the stock ledger and source audit tables;
it does not replace them. Booking allocation, checkout, returns and loss remain
in their existing lifecycle histories. A repair or creation's stock movement
does not produce a second management event. Retries returning a saved receipt
produce no new event. A failed audit insert rolls back its parent mutation.
Concurrent item-edit retries serialize their actor/operation key before locking
an item, so identical retries resolve to one saved receipt rather than racing
the unique audit key.

Audit capture starts when this migration is applied. It does not backfill old
events or invent historical creation actors/reasons. Earlier evidence remains
in the original source tables. Manual SQL maintenance outside the guarded
commands is not a supported inventory management flow.

## Staff history API

`GET /api/admin/inventory/:id/audit?page=1&limit=20&action=all`

- Requires an authenticated admin or lab aide; database RLS independently
  requires an active, verified staff account.
- Page is 1–10000 and limit is 1–50. `action` accepts `all` or an action above.
- Returns `{entries,total,page,limit,truncated}`. Entries use the database
  names: `before_state`, `after_state`, `actor_name`, `operation_id`, etc.
- Sorts newest first by `created_at`, then `id` for stable ties.
- No new events is a successful empty array, including for an unknown item ID;
  the inventory catalogue remains the source for item existence.
- Invalid filters return `400 INVALID_AUDIT_QUERY`; an unsuccessful read returns
  `503 INVENTORY_AUDIT_UNAVAILABLE`. Provider error details are not exposed.

Never write audit entries from the browser. Ordinary users cannot insert,
update, delete or invoke the private audit writer. The append-only trigger also
rejects privileged row updates/deletes; it does not claim to defeat a database
owner deliberately disabling its own protections.

## Retirement and reactivation API

`PATCH /api/admin/inventory/:id/active`

```json
{
  "operationId": "<new UUID for a new intent>",
  "expectedUpdatedAt": "<exact saved item.updatedAt>",
  "isActive": false,
  "reason": "Replaced by the inspected equipment set"
}
```

Use `true` to reactivate. A nonblank reason is required. Both staff roles can
perform this operation. API calls use the signed-in user's token, never a
service-role key. Public RPC: `set_inventory_active`; contract registry:
`mutationContracts.setInventoryActive`.

Success returns `{ok:true,result:{itemId,operationId,updatedAt,isActive,auditId,replayed}}`.
The audit ID identifies the actual saved audit event. Replaying the original
key/payload/version returns the original receipt even after later changes;
it must not toggle the current item again.

Retirement changes selection eligibility only. It does not delete the item,
release reservations, cancel bookings, alter stock/damage buckets or modify
historical snapshots. Existing approved/checked-out bookings can finish their
normal lifecycle. Reactivation does not invent healthy stock and does not undo
rationing. Existing student catalogue/submission guards enforce `is_active`.

Use the shared lifecycle responses: `LIFECYCLE_INVALID` (400),
`LIFECYCLE_FORBIDDEN` (403), `LIFECYCLE_NOT_FOUND` (404), and stale state,
unchanged state or conflicting operation intent (409). An unknown outcome
returns `503 CATALOGUE_STATE_UNCERTAIN`.

## Rationing API

`PATCH /api/admin/inventory/:id/rationing` accepts
`{operationId,expectedUpdatedAt,isRationed,rationLimit,rationNote,reason}`.
The cap is an integer in stored hundredths (`100` is one displayed unit) or
`null` for no cap. Enabled policies require a student-visible note; disabled
policies clear both cap and note. Whole-piece and chemical precision are
validated by the staff UI and guarded server contract.

## Staff UI and recovery

`client/src/admin/AdminInventoryPage.jsx` provides the rationing and
retire/reactivate confirmation dialogs. Both require a reason and preview the
result. Rationing is kept separate from stock availability; retiring blocks
new selection without changing stock, allocations or history, and
reactivation does not restore damaged stock.

Before sending, the UI stores the exact operation key, expected item version
and payload in account/item/operation-scoped browser storage. An unknown result
locks the form and allows only an exact retry; cancel sends no request. A
confirmed receipt refreshes the item and latest 20 audit events. The detail
view shows event, actor, reason and timestamp; audit read failures remain
visible with a retry action. New details edits use the details endpoint and
leave rationing to the dedicated lifecycle route.

Repair/disposal still use the incident-resolution API. Audit entries do not
replace the incident/version read contract needed by S4-29. Category editing
remains outside S4-22's whitelist.

## Migration and verification

Apply `20261205112200_inventory_operation_auditing.sql` after S4-22's
`20261205102721_guarded_inventory_details_edit.sql`, then deploy the server.
This branch update does not apply either migration to the hosted database.
There are no seed records, history resets, email sends or image uploads.

SQL fixtures exercise creation with/without opening stock, changed field and
policy snapshots, repair/disposal, immutable evidence, rollback after audit
failure, verified-role reads, retirement/replay/stale handling and stock
preservation. API tests cover pagination/filtering, role denial, validation,
safe read failures and matching retirement receipts. Separate PostgreSQL
sessions cover concurrent retry and competing staff transitions. Frontend
browser checks use mocked API responses; neither those checks nor this branch
update prove hosted JWT/deployment configuration, live RLS behavior, or
teammate review and integration evidence.
