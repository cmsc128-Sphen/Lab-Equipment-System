# Mutation contracts

> **Return workflow correction — 2026-12-04:** Students physically hand equipment to staff; they do not submit a return report. Use [Staff-recorded returns](staff-recorded-returns.md) for the current API, permissions and card scope. Student-return sections below describe the retired design and must not be implemented. Existing historical data is preserved.


This is the shared contract for backend/frontend/database work. Runtime metadata
for existing operations is in `server/contracts/mutations.js`; shared validation
is in `server/contracts/validation.js`. The registry describes named operations.
It is not a generic dispatcher, authorization engine or automatic retry system.

## Invariants

- Quantities cross the HTTP/RPC boundary as safe integer hundredths. `200` means
  two pieces and `2550` means 25.50 mL. Never rescale an already stored quantity.
- Whole-piece rules depend on the authoritative item's unit. A browser-supplied
  unit must not override the unit stored in the database.
- Dates are `YYYY-MM-DD` strings. Calendar-day validation uses Asia/Manila.
  Timestamps/versions remain exact timestamp strings returned by the server;
  do not round or reformat a version before sending it back.
- The authenticated user supplies ownership/actor identity. Every command checks
  stored permissions, current state and relevant resources inside its SQL operation.
- A stock-changing operation and its audit/event records commit in one transaction.
  Client code and Express must not implement a multi-step stock transaction.
- No HTTP handler retries a mutation automatically. A lost connection does not
  establish whether the database committed.
- Query refreshes do not mutate stock or enqueue notifications.

## Current compatibility contracts

These differences are deliberate and remain unchanged by the modular refactor.

| Operation | HTTP input identity/version | Success | Unknown outcome / recovery |
| --- | --- | --- | --- |
| Submit booking | `submissionKey`; no expected version | 201 new or 200 replay; `{id,reference,status,createdAt}` | 503 `SUBMISSION_UNAVAILABLE`; resend identical original payload/key |
| Revise own Pending booking | `PUT /api/bookings/:id`; `operationId` + `expectedUpdatedAt` | 200 `{id,reference,status,updatedAt,revision,replayed}` | 503 `REVISION_UNAVAILABLE`; resend identical payload/key/version |
| Staff decision | Path request ID and `updatedAt`; no operation key | 204, no JSON body | 503 `DECISION_UNAVAILABLE`; refresh and reconcile state before another decision |
| Cancel own Pending booking | `POST /api/bookings/:id/cancel`; `expectedUpdatedAt`; no operation key | 200 `{id,reference,status,kind,updatedAt,released}` | 503 `CANCEL_UNAVAILABLE`; refresh before retry |
| Staff cancel / expire unclaimed booking | `POST /api/admin/bookings/:id/cancel`; `expectedUpdatedAt`; no operation key | 200 `{id,reference,status,kind,updatedAt,released}` | 503 `CANCEL_UNAVAILABLE`; refresh before retry |
| Adjust stock | Path item ID, `operationId`, `expectedUpdatedAt` | 200 `{ok:true,result:{itemId,stock,updatedAt,replayed}}` | 503 `ADJUST_UNCERTAIN`; resend identical original payload/key/version |
| Create item | Unique `code`; no operation key/version | 201 `{ok:true,item:{id,code,name}}` | 503 `CREATE_FAILED`; look up the submitted code before retrying |
| Set own duty | Explicit `isOnDuty` boolean | 200 saved profile ID, duty and assignment counts | 503 `DUTY_UNAVAILABLE`; refresh/retry the same desired boolean, never invert blindly |

Pickup deadline for staff expiry (agreed policy for S4-19): a booking can be expired once its saved Pickup date has ended in Asia/Manila, so from the next Manila day onward. There is no separate setting and no automatic expiry; staff choose Expire unclaimed. Cancelling or expiring a booking cancels its unsent (`queued` or retryable `failed`) email deliveries, and the worker never claims a delivery for a cancelled booking. Deliveries already `sending`, `accepted`, `delivered` or `uncertain` are left unchanged.

Do not add `operationId` to existing RPC calls without changing their database
contracts. Booking decisions are guarded against repeated state changes but do
not currently return a replay result like stock adjustments. Creation is protected
by unique code but does not have a persistent replay result. Do not advertise a
stronger guarantee than the implemented operation provides.

An unchanged booking retry can return Approved/Disapproved/Ready rather than
Pending; accept the saved reference and actual status. A submitted draft must be
durably stored before its first mutation is sent. Deliberate logout clears local
draft/cart; explicit reauthentication preserves an unresolved account-scoped
attempt. Another account must never see that attempt.

## Contract for new stock/lifecycle operations

For pickup, cancellation/release, inspection, repair/disposal or write-off, agree
the following before implementing a page:

1. Name the operation and its endpoint/RPC; define allowed source/target states,
   authorized roles/owners and affected stock buckets.
2. Use a persisted UUID `operationId` generated once per intended change. Persist
   the exact payload before sending. Do not generate another key on an uncertain
   response, reload or reauthentication.
3. Use `expectedUpdatedAt` for an existing mutable resource. Additional resources
   must be locked/rechecked by SQL. A version is not an idempotency key.
4. Lock/check the operation identity and compare its saved payload. An identical
   replay returns the original result before rejecting its now-old version. Reuse
   with changed intent is a conflict, not a second mutation.
5. Commit state, quantities, actor/time, audit records and notification events
   together. Partial returns retain independent outstanding balances.
6. Return an explicit confirmation after commit. Prefer this envelope for new
   operation-ID endpoints, while preserving the existing envelopes above:

```json
{
  "ok": true,
  "result": {
    "resourceId": "resource-uuid",
    "operationId": "original-operation-uuid",
    "updatedAt": "exact-saved-timestamp",
    "replayed": false
  }
}
```

Include relevant saved balances/status in the result when the page needs them.
This envelope is a convention for future operations, not a claim those endpoints
already exist. Adding a new operation still requires its reviewed SQL migration.

## Errors and recovery

Keep the public error envelope `{error:{code,message}}`, with stable machine codes
and safe user messages. Additional conflict metadata must be explicitly safe and
documented; stock conflicts currently include current balances/version.

Distinguish three outcomes:

- **Authoritative rejection:** the operation established that the requested
  change was rejected. Correct input or permissions; do not silently replace an
  unresolved earlier intent.
- **Conflict:** saved state/version or operation intent differs. Refresh or look
  up the existing outcome and require deliberate review before a new mutation.
- **Uncertain:** network timeout, reset, unavailable service, malformed success
  body, or unrecognized database failure. Keep the original intent and use that
  operation's recovery policy. Do not claim the change failed or succeeded.

HTTP status alone does not prove whether an earlier attempt committed. In
particular, a 401 during recovery says the session must be renewed; it says
nothing about whether the previous booking was saved. Do not print raw database
errors, tokens, full provider payloads or passwords in logs/responses.

For new endpoints, document the code-to-outcome/recovery mapping beside the
operation and add a regression for an unknown result. Retain current codes for
existing clients. Any response-shape or RPC-signature change needs coordinated
consumer tests and, for SQL changes, a versioned migration.

## Acceptance checklist

- Authorized/unauthorized/foreign-owner calls, including direct RPC access.
- Invalid input, whole pieces, precision, safe integers and calendar boundaries.
- Stale version and concurrent-operation behavior without stock inflation.
- Same payload/key replay after a lost response and after reopening the client.
- Reusing a key with different intent, and distinct genuine new operations.
- Atomic failure: no orphan record, partial stock write or missing audit/event.
- Correct outcome/status after refresh and account switching.
- Notification retry cannot repeat the source booking/stock operation.

API tests mock provider boundaries; SQL tests verify database rules separately.
Real multi-transaction concurrency, hosted Auth callbacks, SMTP inbox delivery and
deployment behavior require separately recorded integration evidence.


## Pickup and return foundation

The S4-09 migration adds `checkout_booking` and `submit_return_request` database
RPCs. Their quantity rules, replay receipts, return-event snapshot and proposed
HTTP adapter contracts are in [pickup-return-contracts.md](pickup-return-contracts.md).
These RPCs are registered in the runtime metadata; their Express routes/pages
and inspection mutation remain feature-card work. Existing endpoint envelopes
are unchanged.
