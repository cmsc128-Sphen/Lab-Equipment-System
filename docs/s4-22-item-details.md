# S4-22: Guarded inventory details

PR #41 now incorporates `main2` at `02e73bb`. Keep the existing creation,
stock adjustment, damage resolution and rationing endpoints when merging it.
This feature edits descriptive metadata through the selected-item panel;
Adjust stock remains a separate action.

## API and database contract

`PATCH /api/admin/inventory/:id` accepts changed `name`, `specification`,
`location`, `tags`, and `lowStockThreshold`, plus an optional `reason`.
It requires `operationId` and the exact `expectedUpdatedAt` read from the item.
Quantities use the existing scaled integer representation. Piece thresholds
must be whole pieces. An empty specification, location or tags list clears
that field; omitted fields remain unchanged.

Authentication uses the staff user's token. The database independently checks
an active, verified admin or lab aide. Clients cannot write item-edit audit
rows directly. An append-only audit records actor, item code, changed values,
reason, operation key and saved version. Historical booking snapshots and all
stock buckets remain unchanged. Unit, type, category, code, return policy,
retirement and rationing are outside this metadata endpoint.

A confirmed response contains `ok: true` and a `result` with matching `itemId`
and `operationId`, a valid `updatedAt`, and boolean `replayed`. Repeating the
same account/key/payload/version returns the original receipt. Reusing a key
for another item, payload, reason or expected version is rejected. Concurrent
retries produce one edit and audit row.

Version conflicts return `409 ITEM_CONFLICT` and the current editable fields.
The dialog keeps the typed values for comparison; confirming deliberately
creates a new operation against the refreshed version. Known validation and
not-found rejections allow correction. Network errors, expired sessions,
permission failures and invalid receipts retain the original recovery intent.

## Browser recovery

Before sending, the dialog persists and verifies an account/item-scoped copy
in local storage. Reopening or reloading restores that exact intent and locks
the fields while its outcome is unknown. The recovery button repeats the same
request. A valid receipt clears the copy and refreshes the inventory. Account
changes remount the inventory workspace and cannot expose another user's
saved edit through the form.

Storage failure prevents the request from being sent. Corrupted recovery is
shown as an error rather than silently replaced. Explicitly discarding a copy
requires confirmation and does not undo a potentially committed edit; check
the saved item before starting a new operation. Ordinary unsent form edits
are discarded on closing the modal.

## Deployment and review

Apply `supabase/migrations/20261205102721_guarded_inventory_details_edit.sql`
before deploying the updated API and client together. It replaces the PR's
unapplied, backdated `20261201090000` migration. `database/inventory-details.sql`
is a matching standalone reference, not a second migration to execute.
No hosted migration was applied during this branch update.

Automated coverage includes API authorization/field validation, SQL replay,
stale versions, audit immutability and stock isolation; durable browser recovery
after a lost response or expired session; and real PostgreSQL concurrent
same-key retries and cross-item key collisions. Browser Auth/API are mocked;
production JWT/configuration and visual acceptance still need team review.
Keep S4-22 in Review & Test until that review is complete.
