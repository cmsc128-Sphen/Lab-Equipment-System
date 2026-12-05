# S4-09 lifecycle contracts: implementation handoff

> **Return workflow correction — 2026-12-04:** Students physically hand equipment to staff; they do not submit a return report. Use [Staff-recorded returns](staff-recorded-returns.md) for the current API, permissions and card scope. Student-return sections below describe the retired design and must not be implemented. Existing historical data is preserved.


Decision date: 2026-12-03. This is the implementation specification selected for
the team. It is not a claim that the new endpoints, mutations or pages exist.
The shared migrations and write adapters have since been implemented locally;
see [implementation and deployment status](s4-08-09-implementation.md) for the
verified boundary and remaining feature integrations. The examples below remain
the shared contract, not a claim of hosted deployment or completed pages.
Current source was inspected on `feat/s4-01`; compare the eventual integrated
`main2` before writing migrations. Use additive migrations and preserve history.

## 1. Existing foundation versus remaining work

The existing foundation supplies `request_fulfillments`, `return_requests`,
`return_request_items`, `return_inspections`, `return_inspection_items`, and
`lifecycle_operations`, with the guarded `checkout_booking` and
`submit_return_request` RPCs. Preserve those names and signatures. The foundation
was applied to the connected hosted project on 2026-12-02; an older statement in
`pickup-return-contracts.md` saying otherwise is historical.

Inspection mutations, damage/repair/disposal, missing/loss handling, chemical
usage, rationing and the corresponding HTTP/UI integrations still require their
own implementation and tests. Do not implement duplicate return or inspection
tables under different names. Existing notification tables/worker are reused.

This specification covers the shared S4-09 contracts supporting S4-18, S4-24,
S4-26–32, and records/email integration. Metadata editing, ordinary restocking,
registration and staff duty retain their existing contracts.

## 2. Ownership and integration order

| Owner | Responsibility |
| --- | --- |
| JD | S4-09 shared schema/RPC foundation and security/concurrency review; S4-30 missing/loss operations; email contracts and integration |
| Marc | S4-18 pickup UI/API; S4-27/28 inspection UI/API and partial-return behavior; provides realistic payloads and integration tests |
| Iven | S4-26 student return submission UI/API; S4-31 chemical reconciliation UI/API; student history/overdue behavior |
| Ethan | S4-24 rationing UI/API; S4-29 incident repair/disposal UI/API; S4-33 staff records and release checks |

Feature owners implement their adapters/services and tests. JD coordinates shared
migrations; he is not the sole implementer of every feature's backend. Add new
operations to `server/contracts/mutations.js`. Keep domain code under
`server/bookings/` or `server/inventory/`; do not rebuild the router or monolith.

Integrate in this order: pickup → student return report → inspection/partial
returns → damage and missing resolutions → chemical reconciliation → rationing
and records → notification/deployment acceptance. Rationing can be developed in
parallel after its fields and enforcement rules below are implemented together.

## 3. Shared data and permission rules

- Quantities are safe integer hundredths: `500` means 5 pcs; `12550` means
  125.50 mL. `pcs` quantities must be multiples of 100. Convert only at UI
  boundaries. Reject negatives, unsafe integers, duplicate/foreign line IDs and
  unknown payload fields. Cap mutation line arrays at 100; larger existing
  bookings require an explicitly reviewed compatibility change, not truncation.
- UUIDs identify entities. Preserve exact server timestamp strings for version
  checks; never round-trip them through a JavaScript Date before submitting.
- Notes/reasons are plain text, trimmed, maximum 2,000 characters. Render them as
  text. Reasons are mandatory for reduced pickup, damage, not-received findings,
  missing flags, repair/disposal, loss and chemical corrections.
- Only active, verified, unbanned accounts are eligible. Stored roles and
  ownership govern permission, including direct RPC calls. No browser service key.
- `admin` and `lab_aid` may process pickup, inspection, missing flags, repair,
  damaged disposal and initial chemical usage. Only `admin` may authorize a loss
  write-off or correct finalized chemical usage. Both staff roles manage
  rationing, matching existing inventory management permissions.
- Duty controls alert eligibility only. Off-duty staff remain authorized to work.
- Students read their own booking/return/inspection outcomes, not other students'
  records or operational delivery/claim details. Staff read operational records.
- Clients cannot directly write stock buckets, fulfillment balances, inspections,
  incidents, policy history or operation receipts. Public invoker RPCs call guarded
  private definers. Revoke anonymous execution and direct browser writes.
- Retain booking/item/unit snapshots. Renaming or retiring an item never rewrites
  old booking lines or deletes their history. Retired items cannot be newly
  selected; existing loans can still be returned and resolved.

## 4. Status and completion rules

Keep existing database values:

| State | Meaning |
| --- | --- |
| `pending` | Awaiting staff decision; student may edit under existing version guards |
| `approved` | Allocations reserved, not issued |
| `ready` | Prepared for pickup, still not issued |
| `denied` | Disapproved; no issued balance |
| `cancelled` | Cancelled/expired under the existing cancellation contract |
| `claimed` | Pickup recorded; no return report currently awaiting inspection |
| `return_pending` | At least one return report awaits inspection |
| `closed` | All issued obligations are settled |

After pickup and after each inspection/loss/usage operation, derive the parent
status atomically in the database, in this priority order:

1. If any return report is `awaiting_inspection`, use `return_pending`.
2. Otherwise, if any reusable quantity is outstanding or any issued chemical
   line lacks complete usage reconciliation, use `claimed`.
3. Otherwise, use `closed`.

This means an equipment-free, disposable-only pickup may close immediately;
chemical-only pickup stays claimed until usage is recorded. The original pickup
receipt remains immutable even if a later operation closes the booking.
The current pickup implementation always saves claimed; applying this completion
rule requires an additive RPC replacement with the same signature/result fields.
Return the actual newly saved status; do not rewrite historical pickup receipts.

Return-report states stay `awaiting_inspection` and `inspected`. Finalize a report
once, with every reported line accounted for. A later physical delivery gets a
new report/reference. A partial inspection does not reopen or modify the first
finalized inspection. Do not introduce a competing `partially_returned` database
status: expose outstanding quantities and an explanatory UI label instead.

Overdue is derived, not a replacement status: reusable outstanding > 0 and the
Manila calendar date is after `return_date`. A student report alone does not stop
overdue; staff verification settles physical quantities. Never auto-write off.

## 5. Stock and fulfillment invariants

At all times:

```text
items.total = available + reserved + checked_out + unusable
all buckets >= 0
outstanding = issued - returned_good - returned_damaged - authorized_loss
reportable = outstanding - quantities in awaiting-inspection reports
```

| Operation | Atomic bucket changes for quantity Q |
| --- | --- |
| Approval | available −Q; reserved +Q |
| Preparation | No stock change |
| Pickup of reusable equipment | reserved −approved; available +(approved−issued); checked_out +issued |
| Pickup of chemicals/disposables | reserved −approved; available +(approved−issued); total −issued |
| Student return report | No stock or physical-outstanding change |
| Good verified receipt | checked_out −Q; available +Q; fulfillment returned_good +Q |
| Damaged verified receipt | checked_out −Q; unusable +Q; fulfillment returned_damaged +Q |
| Not received / missing flag | No stock change; remains outstanding |
| Authorized loss | checked_out −Q; total −Q; fulfillment loss_resolved +Q |
| Repair | unusable −Q; available +Q |
| Damaged disposal | unusable −Q; total −Q |
| Chemical usage record/correction | No stock change; already consumed at pickup |

Damage received physically settles that quantity of the student's loan. Subsequent
repair/disposal is an inventory responsibility and does not reopen the loan.
Example: of 5 issued, 3 received good and 1 damaged leaves 1 outstanding. Staff
inventory gains 3 available and 1 unusable; neither the missing unit nor the
damaged unit becomes available. Existing healthy stock remains student-visible.

## 6. Write endpoints and payloads

All new HTTP writes use the caller's bearer token and return
`{ "ok": true, "result": <validated RPC result> }`. Existing endpoints keep
their established envelopes. Use HTTP 200 for confirmed new-operation results
and replays; `replayed` distinguishes them.

Every new operation below takes `operationId`, `expectedUpdatedAt` and optional
`notes`, except where a required `reason` is specified. Map camelCase to the
corresponding `p_` arguments; actor identity always comes from Auth.

| HTTP route | RPC | Version target / permission |
| --- | --- | --- |
| `POST /api/admin/bookings/:id/pickup` | Existing `checkout_booking` | Booking; staff |
| `POST /api/bookings/:id/returns` | Existing `submit_return_request` | Booking; owning student |
| `POST /api/admin/returns/:id/inspection` | New `inspect_return_request` | Return report; staff |
| `POST /api/admin/bookings/:id/missing` | New `flag_missing_equipment` | Booking; staff |
| `POST /api/admin/bookings/:id/loss` | New `resolve_missing_equipment_loss` | Booking; admin |
| `POST /api/admin/inventory/:id/damage/:incidentId/resolve` | New `resolve_damaged_inventory` | Incident plus item version; staff |
| `POST /api/admin/bookings/:id/chemical-usage` | New `record_chemical_usage` | Booking; staff |
| `POST /api/admin/bookings/:id/chemical-usage/:usageId/corrections` | New `correct_chemical_usage` | Usage revision version; admin |
| `PATCH /api/admin/inventory/:id/rationing` | New `set_inventory_rationing` | Item; staff |

Existing RPC signatures are documented in `pickup-return-contracts.md`. New RPCs
use `(p_<target>_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz,
p_items jsonb, p_notes text default '')` for line operations. Item/incident and
rationing operations use their explicitly named fields below instead of `p_items`.
Do not add unused generic JSON arguments to every existing mutation.

Exact new RPC argument names (UUID/timestamptz fields as above; notes/reason are
text, line arrays JSONB, quantities BIGINT and flags BOOLEAN):

| RPC | Arguments in order |
| --- | --- |
| `inspect_return_request` | `p_return_id, p_operation_id, p_expected_updated_at, p_items, p_notes` |
| `flag_missing_equipment` | `p_request_id, p_operation_id, p_expected_updated_at, p_items, p_notes` |
| `resolve_missing_equipment_loss` | `p_request_id, p_operation_id, p_expected_updated_at, p_items, p_reason` |
| `resolve_damaged_inventory` | `p_item_id, p_incident_id, p_operation_id, p_expected_updated_at, p_expected_item_updated_at, p_action, p_quantity, p_reason` |
| `record_chemical_usage` | `p_request_id, p_operation_id, p_expected_updated_at, p_items, p_notes` |
| `correct_chemical_usage` | `p_request_id, p_usage_id, p_operation_id, p_expected_updated_at, p_used, p_discarded, p_reason` |
| `set_inventory_rationing` | `p_item_id, p_operation_id, p_expected_updated_at, p_is_rationed, p_ration_limit, p_ration_note, p_reason` |

Only `p_notes` defaults to empty text. Required reasons have no default; nullable
`p_ration_limit` is still an explicitly supplied argument. Check that a usage ID
belongs to the route's booking and an incident ID belongs to its catalog item.

New request-scoped results always include requestId, requestReference,
bookingStatus, operationId, updatedAt (saved booking version), and replayed.
Missing/loss results additionally return the affected incident IDs and remaining
quantities; chemical results return usage/revision IDs and saved measurements.
Correction results also include usageUpdatedAt for the next usage-version check.
Damage resolution returns itemId, incidentId, action, quantity, unresolvedQuantity,
operationId, updatedAt (item version), incidentUpdatedAt and replayed. Rationing
returns the policy result specified below. Existing RPC result shapes stay intact.

### Pickup

```json
{
  "operationId": "<uuid>",
  "expectedUpdatedAt": "<exact booking timestamp>",
  "items": [{ "requestItemId": "<booking line uuid>", "quantity": 500 }],
  "notes": "Verified handover at the lab desk"
}
```

Only Ready bookings may be picked up. Include every positive approved line once,
including zero for a line not handed over. Actual quantity cannot exceed its
allocation. One handover finalizes the allocation; there is no second pickup of
the remainder. Release all unissued reservations in that same transaction.
All-zero pickup is rejected; use cancellation/release instead. Require notes if
any quantity is below its allocation. This notes check is an additive hardening
of the existing RPC, not already-enforced behavior.

Marc places pickup confirmation in staff booking details; there is no separate
student pickup-confirmation page. Show approved versus actual quantities and a
confirmation preview. Default actual quantities to approved quantities, but staff
must explicitly confirm physical handover.

### Student return report

```json
{
  "operationId": "<uuid>",
  "expectedUpdatedAt": "<exact booking timestamp>",
  "items": [{ "requestItemId": "<booking line uuid>", "quantity": 500, "condition": "unspecified" }],
  "notes": "Optional student notes"
}
```

Allow any nonempty subset of returnable, issued, reportable equipment. Condition
is `unspecified`, `good` or `damaged` and remains a student claim. Reject chemicals,
foreign lines, over-reporting and quantities already covered by an active report.
Retain the current distinct `RET-...` reference and `return.submitted` event.

For this release, inspection requires an existing student report. Do not silently
create reports by impersonating a student or insert unreported lines during
inspection. A staff-created walk-in intake would be a separate explicitly
authorized operation, not an implicit extension of this RPC.

### Staff inspection

```json
{
  "operationId": "<uuid>",
  "expectedUpdatedAt": "<exact return report timestamp>",
  "items": [{
    "returnItemId": "<return_request_items.id>",
    "good": 300,
    "damaged": 100,
    "notReceived": 100,
    "notes": "One cracked beaker; one unit not presented"
  }],
  "notes": "Physical count verified"
}
```

`returnItemId` identifies the report line, not an item catalog ID or booking line.
Require every report line exactly once. Each quantity starts blank in the UI;
staff explicitly enter zero or a measured count. Never initialize all reported
quantities as verified good. For each line, good + damaged + notReceived must
equal the stored reported quantity; the client does not supply that total.
Require line notes when damaged or notReceived is positive.

One transaction inserts the immutable inspection/observations, updates physical
stock and fulfillment counters, creates damage incidents, settles matching missing
flags for physically received quantities, marks the report inspected, recomputes
the booking state and writes its receipt/stock ledger. A notReceived quantity
becomes reportable again once that report is inspected; it stays outstanding.

New inspection result:

```json
{
  "requestId": "<booking uuid>",
  "requestReference": "REQ-...",
  "returnId": "<return uuid>",
  "returnReference": "RET-...",
  "inspectionId": "<inspection uuid>",
  "status": "inspected",
  "bookingStatus": "claimed",
  "operationId": "<uuid>",
  "updatedAt": "<saved booking timestamp>",
  "returnUpdatedAt": "<saved return timestamp>",
  "replayed": false
}
```

Keep the existing pickup/return-submission result shapes unchanged. Their
`updatedAt` is the booking version; return submission also supplies
`returnUpdatedAt`. Consumers refetch current details after a saved receipt.

## 7. Missing, damaged and chemical resolution contracts

### Missing and authorized loss

Missing flag body: common operation/version fields plus
`items: [{requestItemId, quantity, notes}]`; require positive quantities and
notes. Flagged quantity cannot exceed outstanding minus already-open missing
flags. A flag does not reduce reportable quantity or write off a loan.

Loss body: common operation/version fields plus
`items: [{missingIncidentId, quantity}]` and required `reason`. Only admin may
finalize loss. Limit it to that incident's unresolved quantity and the current
fulfillment outstanding. Reject loss on a line with an awaiting-inspection report;
inspect the pending delivery first. Never add fines or auto-resolve a due date.

When flagged equipment is found, process a real good/damaged return through the
normal inspection operation. Allocate received quantities to open missing flags
oldest first, without counting them twice in fulfillment balances. Flags and
resolutions remain in history even after their unresolved balance reaches zero.

### Repair and damaged disposal

Body: `operationId`, `expectedUpdatedAt` (incident version),
`expectedItemUpdatedAt`, `action: "repair"|"dispose"`, positive `quantity`,
and required `reason`. RPC parameters are `p_item_id`, `p_incident_id`,
`p_operation_id`, `p_expected_updated_at`, `p_expected_item_updated_at`,
`p_action`, `p_quantity`, `p_reason`.

Resolve a specific damage incident; never edit the aggregate unusable bucket
directly to pretend an item was repaired. Reject excess resolution or missing
versions. Partial repair/disposal is allowed. Keep the original damaged return
and add immutable resolution records. Student availability increases only for
verified repaired quantities, never for disposals.

### Chemical usage

Initial usage body: common operation/version fields plus
`items: [{requestItemId, used, discarded, notes}]`. A nonempty subset is allowed;
each supplied issued chemical line is reconciled in full exactly once:
used + discarded = issued. Require explicit measurements, including explicit zero
where appropriate. No chemical return request or stock credit is created.

Corrections use the dedicated admin route with `operationId`, `expectedUpdatedAt`
(the active usage revision), `used`, `discarded`, and required `reason`. Link the
new immutable revision to the original usage; retain earlier revisions. Validate
the same issued total. A correction cannot change issued quantity, stock, or the
fact that a fully reconciled line is settled. No delete/reinsert history editing.

Nonchemical no-return disposables settle on issue and do not require invented
usage measurements. Chemical reporting is accounting, not chemical restocking.

## 8. Rationing contract

Add item fields `is_rationed boolean not null default false`,
`ration_limit bigint null`, and `ration_note text not null default ''` (max 500).
The limit is in hundredths, positive and a whole-piece multiple for `pcs`.
Enabling rationing requires a nonblank student-visible explanation. A null limit
means a visible advisory only; a nonnull limit is an enforced per-booking-line
cap. Disabling clears the active limit/note, preserving policy history.

Body: `operationId`, `expectedUpdatedAt` (item), `isRationed`, `rationLimit`,
`rationNote`, required `reason`. The RPC takes corresponding `p_` arguments plus
`p_item_id`. Return itemId, operationId, saved updatedAt, replayed and saved policy.

Show the badge/explanation in inventory and booking. Enforce a nonnull cap in
student submission, Pending edits, and staff approval under item locks; direct
RPC calls must not bypass it. Reject duplicate lines rather than letting them
split a capped item. A Pending booking above a newly applied cap needs a reduced
allocation before approval. Already Approved/Ready allocations are grandfathered;
pickup honors them. Policy changes do not revoke reservations retroactively.
Do not claim this cap is a per-student rolling quota; S4-08 is separate.

## 9. Additional storage and migration boundaries

These names are selected for new migrations; they are not present just because
they appear here:

- `damage_incidents`: immutable source return-line/item linkage and original
  damaged quantity; guarded repaired/disposed counters, derived unresolved
  balance and monotonic version. One source incident per damaged inspection line.
- `damage_resolutions`: immutable incident, action, quantity, actor, reason,
  operation and timestamp; partial resolutions cannot exceed the incident balance.
- `missing_incidents` and `missing_resolutions`: original reported quantity and
  immutable found-good/found-damaged/loss outcomes with actor/time/source links;
  guarded counters/version permit no over-resolution. Link each found outcome to
  its actual inspection; do not add a second fulfillment return increment.
- `chemical_usage_records` and `chemical_usage_revisions`: issued-line linkage,
  active revision/version and immutable measurements, reasons and actor/time.
  Only chemical lines belong here; issued quantities come from fulfillment.
- `inventory_policy_changes`: immutable before/after rationing policy plus actor,
  reason, operation and time.
- `inventory_operations`: item-scoped immutable receipts for damage resolution
  and rationing, unique `(actor_id, operation_id)`, with kind, item_id, normalized
  payload and result. Use the same account/key advisory-lock namespace as lifecycle
  receipts to reject cross-domain key reuse. Do not make request_id nullable on
  existing lifecycle receipts just to fit item-only changes.

Extend the lifecycle kind constraint for `inspect_return`, `flag_missing`,
`resolve_loss`, `record_chemical_usage`, `correct_chemical_usage`. Reject reuse of
a key across kinds or between lifecycle and inventory receipt stores. Reuse the
existing return/inspection tables and stock ledger. Each incident/resolution has
foreign keys, nonnegative/safe quantity constraints, whole-piece checks where
applicable, useful FK/queue indexes, RLS and revoked direct browser writes.

Cross-store key checks must also be added to the existing pickup/return RPC
bodies without changing their public signatures. New request-scoped operations
advance the parent booking's monotonic updated_at even if its status stays the
same, so flags/usage/inspection changes are visible to later version checks.
Incident/usage aggregates expose their own monotonic versions for resolution.

Immutable observations/history/receipts have append-only triggers. Mutable
aggregate counters have guarded write paths and monotonic versions. New
migrations must also work on a nonempty database and retain old snapshots; do
not infer historical physical pickups, damage incidents or usage measurements.
Legacy orphan unusable stock requires an explicit audited reconciliation before
incident-based repair; never invent an inspection to make the totals match.

No reset, seed/demo-account creation, image storage, calendar or export feature
belongs in these migrations. Preserve current tables and RPC compatibility.

## 10. Read contracts and page handoff

New reads use `{items,total,page,limit,truncated}`, default page 1 / limit 20,
maximum limit 100, positive bounded page values. Filter/search/order in the server
query before pagination; order ties by stable UUID. Do not fetch whole histories
to paginate in React. New dates use ISO calendar strings, timestamps ISO strings,
and quantities integer hundredths. Preserve existing booking read envelopes.

| Read | Required behavior |
| --- | --- |
| Existing booking detail | Add fulfillment balances, pending reported quantities, chemical reconciliation flags and authorized action flags; preserve current fields |
| `GET /api/bookings/:id/returns` | Owner's paginated reports and inspected outcomes for that booking |
| `GET /api/admin/returns` | Staff queue, default awaiting_inspection, search request/return reference or student; status and submitted-date range filters |
| `GET /api/admin/returns/:id` | Booking/student snapshot, report version, every report line and original reported quantity, fulfillment balances, stored inspection if finalized |
| `GET /api/admin/inventory/:id/damage` | Incident-level original, repaired, disposed and unresolved quantities with source references and versions |
| `GET /api/admin/bookings/:id/missing` | Open/resolved flags and immutable dispositions |
| `GET /api/admin/records` | Staff current/history search, status/date filters and detail links; default submitted-desc order |

Return queue sort values are `submitted_asc`, `submitted_desc`, `return_date_asc`,
`return_date_desc`; default submitted_asc for work order. Records sort values
are `submitted_asc`/`submitted_desc`. Add other sorts only with explicit server
validation and stable tie ordering. Students' existing My Requests remains the
entry to return submission/results; Marc's Returns page is the inspection queue.

Records and My Requests lists use one booking per row, with a short item summary
and a detail view for all items/returns. Paginate bookings before fetching their
lines so a request cannot be split across pages. Item-level storage is unchanged.

Read details provide catalog item ID, requestItemId and returnItemId separately;
do not call all three `id` inside a line DTO. Expose `canPickup`, `canReportReturn`,
`canInspect`, `canResolveLoss` as advisory server-derived capabilities, with all
permissions/state checks repeated inside the mutation. Preserve the existing
shared header/page design. These are frontend connections, not a redesign.

## 11. Concurrency, replay and error rules

Persist the complete normalized intent, actor scope, key and original version
before the first mutation. If browser persistence fails, do not send it. Preserve
an unresolved operation through modal close, reload, session expiry and account
switching. Only its original account can view/replay it. Ordinary unfinished
form inputs may follow existing logout cleanup; unresolved new lifecycle/stock
operations remain recoverable until confirmed or explicitly discarded with a
warning that discarding does not cancel a committed transaction.

Keep authoritative receipts in the database. Lock the actor/key and check an
existing authorized receipt before comparing its old version/state. Identical
replay returns the original result with replayed true; changed intent gives
LIFECYCLE_OPERATION_CONFLICT. Permission revocation still blocks replay. Refetch
current details after a receipt; it describes an operation, not necessarily the
latest state.

Within request-scoped mutations use a consistent order: actor/key advisory lock
→ parent booking → target return and fulfillment rows in ID order → affected
catalog items in item-ID order → incident/usage aggregates in ID order. Item-only
repair/rationing uses actor/key → catalog item → incident/aggregate. All paths
that can touch both an item and incident use item before incident. Never acquire
a parent booking after holding an item-only lock. No SMTP inside transactions.

Save the operation, counters, ledger, observations and required outbox records
atomically. Concurrent pickup/cancellation, two inspections, repeated return
submissions, repair/disposal and loss-versus-return cannot consume/release twice.
Read versions and counts again under locks; frontend checks are advisory only.

Respect the existing stock-ledger unique key `(actor_id, operation_id, item_id)`:
aggregate all deltas per catalog item into one movement per operation, including
a combined good/damaged return. Use existing movement types: return for physical
receipts, adjust for repair, dispose for damaged disposal, write_off for loss.
Incident/resolution records distinguish their exact cause. No stock movement is
inserted for zero physical change, a missing flag, rationing, or chemical usage.

| HTTP | Code / meaning | Required recovery |
| --- | --- | --- |
| 401 | Existing UNAUTHENTICATED | Re-authenticate; preserve unknown earlier outcome/key |
| 403 | LIFECYCLE_FORBIDDEN | No authorized access; do not silently replace an unresolved intent |
| 404 | LIFECYCLE_NOT_FOUND | Missing/foreign target; do not disclose other owners' data |
| 400 | LIFECYCLE_INVALID | Invalid intent; show field/summary errors |
| 409 | LIFECYCLE_QUANTITY | Quantity/precision/overlap violation; refresh and review |
| 409 | LIFECYCLE_STALE | Target changed; fetch current details and require explicit review |
| 409 | LIFECYCLE_STATE | Operation is no longer allowed in the saved state |
| 409 | LIFECYCLE_OPERATION_CONFLICT | Existing key belongs to different intent; reconcile, do not auto-generate a key |
| 409 | RATION_LIMIT_EXCEEDED | Show safe item ID/cap metadata; retain existing booking error compatibility |
| 503 | Operation-specific uncertain code | Keep exact original payload/key and offer deliberate retry |

Uncertain codes: PICKUP_UNCERTAIN, RETURN_UNCERTAIN, INSPECTION_UNCERTAIN,
MISSING_UNCERTAIN, LOSS_UNCERTAIN, DAMAGE_RESOLUTION_UNCERTAIN,
CHEMICAL_USAGE_UNCERTAIN, RATIONING_UNCERTAIN. Chemical corrections share
CHEMICAL_USAGE_UNCERTAIN. Responses use `{error:{code,message}}` with safe text;
never expose provider errors, tokens or full private rows.

An HTTP 4xx on a retry does not, by itself, establish that a previous attempt
failed. Preserve unresolved history until an authorized receipt or explicit
reconciliation establishes its outcome. A stale conflict from a guarded new
operation may start a new intent only after deliberate review. Carry forward
only fields the operator actually edited; do not overwrite concurrent untouched
fields when recomputing a form against refreshed data.

## 12. Notifications and audit

Reuse Gmail SMTP and the existing outbox/duty assignment. Brevo is historical.
Existing booking decision/ready and return.submitted events remain unchanged.
return.submitted occurrence ID is the return UUID, including later partial
reports; do not deduplicate all partial returns under the parent booking UUID.
Retain queued staff alerts when nobody is eligible; duty activation assigns them.

No additional pickup/inspection/repair emails are required for this release.
Students see persisted inspection/condition outcomes in My Requests. New event
types need an explicit template, allowlist, protected working destination and
delivery tests before dispatch. Never call SMTP inside a stock mutation or claim
inbox delivery merely because SMTP accepted a message.

Every stock-changing operation records actor, time, source booking/incident,
reason, operation ID, deltas and after-balance. Inspection/usage observations
record who measured what. Metadata and rationing changes have their own audit
history. Records reads join those histories; exporting is deferred.

## 13. Acceptance gates and minimum examples

Each feature owner provides tests for the UI/service, actual Express adapter,
direct guarded RPC and integrated persisted state. JD reviews shared invariants.
Passing mocks alone does not establish hosted concurrency or real Auth behavior.

1. Approved 6 pcs, actually issued 5: release 1, check out 5, keep the original
   approved snapshot. Reject another pickup and cancellation racing with issue.
2. Issued 5, reported 5, inspected 3 good / 1 damaged / 1 not received: report is
   inspected, booking claimed, outstanding 1, only 3 become available and 1 unusable.
3. Later report/inspection of the last unit closes the reusable-only booking;
   repeated first inspection cannot add stock again. Damaged incident remains
   repairable independently of the closed booking.
4. Two staff inspect the same report concurrently: one result, one ledger effect;
   the loser receives a receipt replay or state/version conflict, never another save.
5. Two student reports cannot reserve the same outstanding return quantity. A
   wholly not-received inspection frees the reporting hold, not the loan itself.
6. Flag 1 missing: no stock change. Admin loss reduces checked-out/total once;
   lab_aid cannot write it off. A found unit instead follows physical inspection.
7. Repair/dispose partially against an incident: reject excess and concurrent
   over-resolution. Healthy units remain borrowable throughout.
8. Issue 100 mL, record 75 used / 25 discarded: no stock credit. Reject 75/30,
   missing measurements and foreign/nonchemical lines; corrections retain history.
9. Ration cap 2 pcs: student submission/edit and staff approval reject 3, including
   direct RPC attempts. Previously approved allocations remain valid after a cap change.
10. Wrong role, inactive/unverified/banned account, foreign booking, forged IDs,
    fractional pieces, unsafe quantities and malformed inputs fail atomically.
11. Lost response → close/reopen → expired session → same-account recovery uses
    the identical key/payload and confirms one outcome. Another account cannot
    see the saved intent. No retry button silently creates a new operation.
12. Refresh after every success shows saved status, balances, conditions, versions
    and history. Check Manila date boundaries for overdue. Verify allowed reads
    and denied direct writes under real hosted roles before release acceptance.

Use isolated fixtures for automation. Do not seed mock users or fabricated stock
into hosted Supabase. A nonempty migration preflight, direct permissions checks,
two-session concurrency checks and teammate review precede a Done claim.

## 14. Definition of S4-09 completion

S4-09 is complete when the shared new schemas, constraints, RPCs, receipt/version
rules, permission boundaries and contracts above are implemented, tested and
reviewed against integrated feature consumers. It does not require JD to build
every feature page, and it is not complete merely because the first foundation
migration is deployed. Individual feature cards retain their UI/API acceptance.

References in this repository: `docs/pickup-return-contracts.md`,
`docs/mutation-contracts.md`, `docs/backend-structure.md`, `docs/testing.md`,
and `server/contracts/mutations.js`.
