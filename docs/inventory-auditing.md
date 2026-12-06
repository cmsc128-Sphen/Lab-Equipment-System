# Inventory operation auditing

This backend work supports S4-20/21/22/23/24/25/29. Ethan owns the Figma
inventory frontend integration. No frontend files are changed by this work.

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

## Frontend handoff

1. Preview the action and require its reason; generate one operation ID.
2. Persist the exact account/item-scoped intent before sending, including the
   saved version. Lock mutation fields during an unresolved save.
3. On an unknown outcome or expired session, restore that same intent after
   login/reload and retry without changing the key or version.
4. On a confirmed receipt, refresh the item and audit history. A replay receipt
   describes the original operation; read the item to learn its current state.
5. On a definitive stale rejection, show the current saved item and require
   deliberate review before issuing a new operation. Cancel sends no request.

Repair/disposal must still use the incident-resolution API, and rationing must
use its existing policy API. Audit entries do not replace the incident/version
read contract needed by S4-29. Category editing remains outside S4-22's whitelist.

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
sessions cover concurrent retry and competing staff transitions. These tests
do not prove hosted JWT/deployment configuration or frontend integration.
