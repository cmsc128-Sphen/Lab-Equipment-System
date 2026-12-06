# Staff-recorded physical returns

Current decision, 2026-12-04: students physically hand equipment to staff. Staff
selects the checked-out booking in Process returns, examines the equipment,
enters good/damaged quantities and notes, previews, and saves. No student form
or advance return report is required. This supersedes the earlier report-first
workflow in Trello and the older lifecycle handoffs.

## Page behavior

- `/staff/returns` has one Bookings awaiting return queue. Its source is bounded
  `GET /api/admin/records?status=active&dateRange=all` (claimed/return_pending).
  Due date does not hide a loan or block an early/late physical return.
- `?request=<UUID>` selects a booking. Search, pagination, loading, empty/error
  handling, role guards and account switching are preserved.
- Equipment fields show issued, received earlier, good/damaged received now,
  and the computed outstanding remainder. Quantity fields start at zero, and a
  cleared field returns to zero when focus leaves it. Equipment uses whole-number
  counts; chemical amounts permit up to two decimals. A positive damaged count
  requires line notes. At least one physical
  receipt is required for an equipment save. Missing investigation and loss are
  separate operations; absence alone is not a loss write-off.
- Partial returns stay open. Later deliveries use the same booking and a new
  staff save/operation key; they never reprocess an earlier inspection.
- Chemicals remain a separately confirmed accounting operation: used plus
  discarded equals actual issued quantity, with no stock credit. Chemical-only
  bookings work without an invented equipment return. Each confirmed mutation
  refreshes versions before another save.
- Exact payload/version/operation IDs are persisted before sending. Unknown
  outcomes survive reload/sign-out for that staff account, and retry replays
  the same operation. Storage failure prevents sending; stale rejections require
  refresh. Legacy inspection recovery remains supported by its existing API.

## API and database

`POST /api/admin/bookings/:id/returns` calls `record_booking_return`:

```json
{
  "operationId": "<UUID retained until confirmed>",
  "expectedUpdatedAt": "<exact booking timestamp>",
  "items": [
    { "requestItemId": "<issued line UUID>", "good": 100, "damaged": 100, "notes": "One cracked" }
  ],
  "notes": "Physical handover"
}
```

Quantities use integer hundredths; 100 means one piece. Only positively received
lines are submitted. Other outstanding lines are unchanged. A successful result
identifies the request, internal RET record, inspection, operation, actual
booking status and updated timestamps, plus `replayed`.

Migration `20261203200403_staff_recorded_returns.sql`:

- Adds `source` and `recorded_by` to existing return audit headers. Historical
  reports retain their original source; new records are `staff_handover` with
  the real staff actor and original borrower owner.
- Validates active/verified admin/lab_aid authority in the database, locks the
  request and affected fulfillments, checks version/state/units/outstanding,
  and creates the internal audit header, lines, inspection, stock movements,
  damage incidents and final booking state in one transaction.
- Reuses the existing private inspection operation. Its deterministic internal
  operation ID and the caller's handover receipt are separate append-only audit
  entries. The external receipt/payload retains the original operation key;
  retries never create another return or stock movement.
- Preserves existing RLS, history and receipts. Public RPC is an invoker wrapper
  over the explicitly guarded private implementation; no server secret is used
  by the request handler.
- Revokes authenticated/anonymous execution on both old student submission
  entry points. The retired student HTTP route responds 410 with instructions
  to hand equipment to staff. No `return.submitted` notification is created.

Original reports/inspection APIs remain for historical reads and recovery of
old inspection attempts. No new student submission UI should be built around
them. Staff records and student My requests continue to read verified inspection
history and balances; RET references now identify internal staff return records.

## Sprint cards

- S4-26: replace student submission with staff physical-return API/atomic receipt
  and security/recovery acceptance; coordinate with S4-09 and S4-27.
- S4-27: staff selects a borrowed booking and fills the inspection form directly.
- S4-28: later handovers are new staff saves against outstanding balances.
- S4-38: booking alerts only; no advance student return request/event exists.
- S4-13: student My requests displays saved results; no Request return action.
- S4-09, S4-07, S4-10, S4-31, S4-33 and S4-39: update contracts, security,
  navigation, chemical independence, audit semantics and test evidence.
- S4-30 adds [investigation/admin loss controls and history](missing-equipment.md); its read migration and real-session acceptance remain pending. Calendar/export/images
  remain deferred; chemical correction and condition filtering remain open.

## Verification boundaries

`database/tests/staff-handovers.sql` runs rolled-back ordinary-role mutations
against an isolated Postgres database: staff audit creation, exact replay,
student denial, partial/later receipt, stale competing staff, excess quantities,
atomic rejection, good/damaged balances, no return alert and chemical closure.
Historical student-report SQL fixtures temporarily restore old grants inside
their rollback-only test transactions; production grants stay revoked.

API/unit/browser tests cover the new route and handover payload, old route 410,
no-report page flow, exact replay after a lost response/session expiry, storage
failure, stale state and records. Browser APIs are controlled fixtures; local
tests are not deployed acceptance or real multi-connection concurrency proof.

Final verification, 2026-12-04: npm run check passed 123 client tests, 110 server tests, 34 database checks, 52 Edge browser scenarios, lint and production build (existing bundle-size warning). The migration was applied to hosted Supabase and its local version was aligned with hosted migration history (20261203200403). The handover SQL scenario also passed there under ordinary authenticated roles inside a rolled-back transaction. No test fixtures, stock changes or emails were retained/sent. Real browser JWT lifecycle acceptance and concurrent separate-connection tests remain.
