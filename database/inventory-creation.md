# Inventory creation

Apply `20261130134933_guarded_inventory_creation.sql` after the existing LES schema.
The standalone equivalent is [inventory-creation.sql](inventory-creation.sql).
This migration is applied to the shared project. It preserves existing items and stock.

`POST /api/admin/inventory` accepts `code`, `name`, `specification`, `type`,
`categoryId`, `unit`, `returnPolicy`, `location`, `initialStock`,
`lowStockThreshold`, and `reason`. Quantities are integer hundredths: 600 means
six pieces. Piece quantities and thresholds must be whole pieces; all quantities
must fit JavaScript's safe integer range.

The public RPC is an invoker wrapper around a private function. Both API and
direct RPC callers need an active, verified, non-anonymous, unbanned staff account.
The database checks category activity and type, lengths, units and precision.
Creation commits the item and, for positive initial stock, its audit entry in one
transaction. Duplicate item codes are rejected without adding stock.

The form resolves category selection against the current item type, including
when categories finish loading late. Inventory reads return saved thresholds and
return policies. `reusable` items are returnable; `no_return` and
`consumable_reconcile` are consumable policies.

Creation does not implement operation-ID replay. After an unconfirmed response,
check the inventory for the submitted code before retrying; do not choose a new
code merely to bypass a duplicate warning. Existing stock adjustments retain
their separate persistent-operation-ID workflow.

Run [tests/inventory-creation.sql](tests/inventory-creation.sql) against a database
with the LES schema and registration trigger. Its temporary accounts and items
are rolled back. It covers authorization, initial stock and audit entry,
duplicate codes, threshold precision, and inactive categories.
