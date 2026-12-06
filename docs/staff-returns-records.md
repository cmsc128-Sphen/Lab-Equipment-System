# Staff Returns and Records

> **Superseded return flow — 2026-12-04:** Follow [Staff-recorded returns](staff-recorded-returns.md). The report-first sections below document the earlier implementation only. The current page has one borrowed-booking queue, staff records physical handovers directly, and a new migration retires student initiation. Records functionality remains applicable.

Implemented locally against the T01–T08 and D01–D06 screens on the Figma
`LES · Complete prototype · Student and staff journeys` page. These changes
replace the staff Returns/Records placeholders, preserve the shared header and
existing student My requests work, and reuse the existing lifecycle migrations.
No new SQL migration was added or applied for these pages.

## Connected routes and contracts

- `/staff/returns`: submitted return report queue, inspection form, preview and
  saved outcome. `?return=<report UUID>` opens a specific RET report.
- `/staff/returns?request=<booking UUID>`: borrowed-bookings view, current
  outstanding equipment and chemical reconciliation, including chemical-only
  loans. Equipment inspection still requires a submitted student report.
- `/staff/records`: one row per request with all item lines, borrower/item/REQ
  search, status and submission-date filters, and bounded pagination.
- `/staff/records/:requestId`: current quantities, review/checkout/inspection
  history, and read-only checkout or inspection snapshots via `?snapshot=`.

New authenticated reads:

| Endpoint | Response |
| --- | --- |
| `GET /api/admin/records` | `{items,total,page,limit,truncated}` |
| `GET /api/admin/records/:id` | `{record}`; optional `snapshot=checkout` or inspection UUID |
| `GET /api/admin/returns` | `{items,total,page,limit,truncated}` |
| `GET /api/admin/returns/:id` | `{report,record}` with complete reported lines and booking context |

List requests accept `page`, `limit` (maximum 20), and `search` (maximum 100
characters). Records also accepts canonical booking `status`, `all` or `active`,
and `dateRange=semester|all`. The semester filter reuses the existing
January/June/August boundaries in Philippine time. Returns accepts
`status=awaiting_inspection|inspected|all` and searches borrower name/ID or REQ/RET
reference. Parent pagination and separate child reads preserve all item lines.

Reads use the current user's Supabase JWT client and existing RLS, with explicit
admin/lab_aid router guards. Missing details return 404; incomplete related
reads return 503 rather than presenting partial data as complete history.
Account changes remount the views and abort old requests.

Existing guarded writes are connected without changing their contracts:

- `POST /api/admin/returns/:id/inspection` -> `inspect_return_request`.
- `POST /api/admin/bookings/:id/chemical-usage` -> `record_chemical_usage`.

## Inspection and accounting rules

- Every report line needs explicit good, damaged and not-received quantities;
  their sum must equal that line's reported quantity. Damaged/not-received
  quantities require per-line notes. Preview precedes save.
- Quantities remain integer hundredths over the API; equipment uses whole
  pieces. The existing database operation controls stock and closure atomically.
- Not received remains outstanding. It does not create a missing investigation
  or loss write-off. A later delivery uses a new student report and inspection.
- Equipment inspection and chemical usage have separate previews and saves.
  Used plus discarded must equal actual issued chemicals; blanks are not zero.
  No chemical remainder is added back to stock. Refresh obtains new versions
  after each confirmed mutation.
- Each save persists its exact payload, version and operation UUID before
  sending. Uncertain outcomes survive reload/sign-out under the originating
  account's recovery namespace. Retry replays the same operation. Storage
  failure prevents the first send, and unresolved operations block new saves.
- An authoritative stale/conflict response requires deliberate refresh. Network
  errors, expired sessions and unverifiable receipts retain recovery details.
  Discarding recovery warns that it does not undo a database change.

## Records and snapshots

Requested, approved and actually issued quantities stay distinct. Current
details show good/damaged receipts, outstanding quantities, confirmed loss and
active chemical usage. Overdue depends on outstanding reusable equipment.
Closed loans with loss or consumable-only completion are not falsely labelled
physically Returned.

Historical snapshots reconstruct balances at checkout or a selected inspection,
remove later receipts/losses, and select chemical revisions valid at that time.
Snapshots are read-only. Timeline actor names come from staff-authorized reads;
readiness uses its recorded event rather than approval time. No ID verification
event is invented.

The inspection timeline and snapshot picker expose the latest 50 inspections;
truncation is explicit. Other bounded historical reads fail closed if they
cannot obtain all required rows. This is not an unlimited audit export. The
timeline currently covers submission, review/readiness events, checkout,
inspections and cancellation; separate missing-resolution and chemical-correction
event timelines remain future integration work.

## Trello impact and remaining scope

Board checked live on 2026-12-04. This implementation did not edit Trello.
Changes are local and uncommitted; link the eventual reviewed PR before claiming
merged/deployed completion.

| Card | Update needed | Remaining acceptance |
| --- | --- | --- |
| S4-27 (Marc) | Staff report queue, inspection preview/save, line validation and recovery are implemented locally | Review and a real student-report -> staff-inspection acceptance run |
| S4-28 (Marc) | Partial balances, later-report selection and final-return display are connected | S4-26 integration, real repeated/concurrent saves and inventory deltas |
| S4-31 (Iven) | Initial chemical accounting and chemical-only flow are connected | Admin correction UI/history and real-session acceptance; keep open |
| S4-33 (Ethan) | Request-based records, search/status/date pagination, current details and snapshots are implemented | Condition filtering, missing/correction history integration and full acceptance; keep open |
| S4-10 (Marc) | Returns/Records are connected pages rather than placeholders, including detail/deep links and responsive layouts | Final shared-navigation/accessibility acceptance across the app |
| S4-07 (Marc/JD) | Add new staff read role-denial tests and ordinary-role SQL read evidence | Real JWT/direct-RPC and cross-workflow security acceptance |
| S4-39 (team) | Add API/unit tests and five browser scenarios covering these pages | Integrated review, real concurrency and deployed acceptance |
| S4-26 (Iven) | Staff now consumes the existing return-submission contract | Student return form/submission/recovery still needs implementation |
| S4-30 (JD/Marc) | Preserve distinction between Not received and Missing | [Investigation/loss controls and history](missing-equipment.md) implemented on feat/s4-30; new read migration and real-session acceptance pending |
| S4-38 (JD) | Return page deep links are available for future alerts | Return event template/dispatch integration and actual delivery remain open |

Export, calendar and image upload remain deferred. No mock inventory/accounts
were inserted. The previous My requests document records the earlier change;
this document supersedes its statement that staff Returns/Records are unchanged.

## Verification

Local `npm run check` passed: 122 client tests, 109 server tests, 32 isolated
database checks, 52 Edge browser scenarios, lint and production build. Existing
bundle-size warning remains. The focused staff API suite also passed after the
last queue-search change. Desktop Returns/Records and mobile detail screenshots
were inspected.

Browser Auth/API responses are controlled fixtures. They cover partial/final
inspection, independent chemical accounting, chemical-only loans, snapshots,
lost-response recovery, session expiry, duplicate-click prevention, storage
failure, stale versions, filters and account switching.

Hosted read-only checks exercised Pending-record/detail and return-queue
PostgREST queries, including escaped search. Ordinary authenticated staff-role
SQL lifecycle/history reads passed inside a rolled-back transaction. The
diagnostic privileged client was not used as evidence of user authorization.
No hosted stock mutation, real browser JWT lifecycle, email send or deployed
end-to-end acceptance is claimed by these checks.
