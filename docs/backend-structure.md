# Backend structure

The backend is organized by feature and responsibility. This refactor preserves
existing HTTP paths, payloads, response envelopes, auth middleware, RPC signatures
and database behavior. It does not require a database migration.

```text
server/
  app.js                    mounts routers and error handling
  index.js                  starts the HTTP listener and optional mail worker
  shutdown.js               awaits HTTP drain and in-flight mail acknowledgement
  auth.js                   verified account and role middleware
  errors.js                 parser/unhandled API error boundary
  supabase.js               user-scoped clients and connectivity
  staff.js                  small own-account duty router
  pickup.js                 configured collection instructions
  contracts/
    validation.js           shared dates, versions, UUIDs and stored quantities
    mutations.js            current RPC/key/version/recovery contracts
  bookings/
    routes.js               path ordering and student/staff middleware
    queries.js              student/staff reads, filters and response mapping
    commands.js             submission/review RPC adapters and safe outcomes
    validation.js           request/decision shape checks
    contracts.js            booking status labels and operation-specific errors
    missing.js              guarded, bounded incident and resolution history reads
  inventory/
    routes.js               path registration and permissions
    queries.js              catalogue/categories and item response mapping
    commands.js             create/adjust RPC adapters and safe outcomes
    validation.js           pagination, creation and adjustment validation
  notifications/
    index.js                explicit worker startup/configuration
    templates.js            booking message content
    transport.js            Gmail transport and SMTP outcome classification
    worker.js               durable claims, send, acknowledgement and lifecycle
  bookings.js               compatibility export for existing callers/tests
  inventory.js              compatibility export for existing callers/tests
  notifications.js          compatibility export for existing callers/tests
  scripts/dispatch-notifications.js  bounded one-shot outbox worker for scheduling
  test/                     public HTTP and worker regression tests
```

## Responsibilities

Routes declare endpoints and attach authentication/role middleware. Keep fixed
paths such as `/bookings/summary` before parameter paths such as `/bookings/:id`.
Keep router factories accepting injected authentication for existing tests.

Queries perform user-scoped reads, bounded pagination, search and response mapping.
They do not allocate stock, produce events or send email. Query normalization owns
the frontend's existing field names so SQL storage names do not leak into pages.

Commands adapt validated HTTP requests to explicit guarded database operations.
They interpret confirmed results, known rejections and uncertain failures without
retrying mutations automatically. Actor identity and role come from authentication,
not request body fields. Database authorization and transactional business rules
remain authoritative, including for direct Supabase RPC access.

Validation checks input shape and normalizes creation fields without accessing
the database. Cross-layer primitives live in `contracts/validation.js`; feature
rules stay in the feature module. Checking an integer in Express does not replace
whole-piece, stock, state or role constraints in SQL.

Notifications consume committed events. Message copy belongs in `templates.js`;
provider details belong in `transport.js`; queue processing belongs in `worker.js`.
Importing these modules must not start a listener, send mail or start polling.
`startNotificationWorker` remains an explicit, opt-in startup call.

## Adding pickup or returns

Add a feature folder when that workflow is implemented. Register its router in
`app.js`, keep reads separate from commands, and follow
[mutation-contracts.md](mutation-contracts.md). Do not add placeholder handlers
that claim an unimplemented state transition succeeds. Coordinate the schema/RPC
with the feature owner before wiring its frontend.

Avoid a repository-wide generic controller/repository layer. A command can call
its named RPC directly; the transaction belongs in PostgreSQL. Keep public API
contracts stable when reorganizing files or changing private SQL implementation.

## Verification

Run `npm run check` from the repository root. Existing API tests still import the
compatibility entry files and exercise the actual modular routers. Contract tests
cover mutation failure envelopes, operation-key forwarding, no implicit retries,
and common precision/date boundaries. SQL tests verify the unchanged database
operations separately. Browser checks continue to test the same frontend routes.
