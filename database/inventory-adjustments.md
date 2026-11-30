# Inventory adjustment contract

Apply the versioned `20261130124932_guarded_inventory_adjustment.sql` migration
after the existing LES schema. The standalone equivalent is
[inventory-adjustments.sql](inventory-adjustments.sql). The migration is already
applied to the shared project. It preserves existing stock and audit records.

`POST /api/admin/inventory/:id/adjust` accepts:

```json
{
  "adjustmentType": "add",
  "quantity": 200,
  "expectedUpdatedAt": "2026-11-30T00:00:00.123456+00:00",
  "reason": "Received two new beakers",
  "operationId": "a6b340cc-ccb0-4140-a6f3-387f8c38af3a"
}
```

Quantities are integer hundredths; 200 means two pieces. The endpoint uses the
caller's bearer session, not a server secret. Its guarded RPC independently
requires active, verified, unbanned admin/lab_aid identity. Students cannot bypass
the API to adjust stock directly through RPC. Public registration cannot grant a
staff role. The public RPC is an invoker wrapper around a private definer.

Each adjustment requires a persistent operation ID. An identical replay returns
the original saved balances/version with `replayed: true`, even when its supplied
version is now old. Reusing the key for different quantities/action/reason fails.
The audit ledger and item balance commit atomically. Available and total change
together; reserved, borrowed and damaged balances are not removed by this screen.
Inactive items reject new changes. Whole-piece and safe integer limits apply.

The item trigger now advances its version using the clock, by at least one
microsecond, including successive operations within a transaction. Stale new
operations return `STOCK_CONFLICT` and current balances. The UI requires a deliberate
confirmation after showing those balances. No response or an invalid response means
an uncertain outcome; retry the same operation rather than creating a new key.

The modal saves the original payload/key in local storage, scoped to account and
item, before sending. Closing/reopening the modal or reloading the browser restores
the pending operation. Its fields stay locked until the outcome is resolved.
Confirmed success removes the draft; a definite validation rejection permits edits.
Do not clear browser storage to recover an uncertain save without checking its
ledger entry first. Requests without an operation key now fail safely, so deploy
the matching server/client updates together.

Staff catalogue loading fetches every API page before returning the result to
search/filter/local pagination. Duplicate rows, changing totals or incomplete
responses fail rather than presenting an incomplete catalogue. The staff URL
`/staff/inventory` redirects to `/inventory/admin/items`. When merging the navigation
branch, preserve the actual inventory route/alias rather than its deferred placeholder.
No other branch has been merged by this fix. Item creation remains separate S4-21 work.

Verification: `database/tests/inventory-adjustments.sql` uses temporary identities
and stock fixtures, rolled back after checking RPC authorization, idempotent replay,
key reuse, stale versions, whole-piece limits, conservation and unverified staff.
Client/API tests mock the network; browser checks mock a 201-item catalogue and
response-lost/conflict flows. No real inventory adjustment is made by these checks.

Supabase advisors also report a separately managed public `create_inventory_item`
definer and the existing leaked-password protection setting; these are outside this
stock-adjustment migration. References:
[definer exposure](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable)
and [password protection](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection).
