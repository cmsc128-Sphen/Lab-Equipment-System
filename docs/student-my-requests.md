# Student My requests

> **Return workflow correction — 2026-12-04:** Students physically hand equipment to staff; they do not submit a return report. Use [Staff-recorded returns](staff-recorded-returns.md) for the current API, permissions and card scope. Student-return sections below describe the retired design and must not be implemented. Existing historical data is preserved.


Implemented against the complete Figma prototype's My requests list and lifecycle
details. This change reads the existing schema; it does not add or apply a SQL
migration, submit returns, change stock, or send notifications.

## Read contracts

- `GET /api/bookings/activity?page=1&limit=4&status=all&dateRange=semester&search=`
  returns `{requests,total,page,limit}`. Each request contains its complete current
  item list and lifecycle activity. Maximum page size is 20 requests.
- `GET /api/bookings/:id/activity` returns `{request}` with items, checkout and
  fulfillment balances, active chemical usage revisions, and the latest 50
  inspections. `historyTruncated` explicitly identifies an abbreviated timeline;
  cumulative fulfillment balances still include all inspections.

Existing `/bookings`, `/bookings/history` and `/bookings/:id` contracts remain
available for existing consumers, including the Pending editor. My requests now
uses the activity endpoints. Its deferred CSV export control has been removed.

The list filters and paginates parent requests before fetching their lines. An
empty embedded item relation filters by item name without cutting matching
requests down to only matching lines. Search can also match request references.
Date range means request submission date; semester boundaries reuse the existing
January/June/August rule in Philippine time. An institution-specific academic
calendar is not introduced here.

Every read uses the authenticated user's Supabase client and an explicit owner
filter. Staff callers are denied by the student router. Lifecycle tables retain
their existing RLS. Missing/foreign detail links return the same 404, incomplete
line/usage reads fail visibly, and account/session changes remount the views so
previous-account results cannot remain on screen. No privileged key is used by
these endpoints.

## Display rules

- Quantities remain integer hundredths across the API; the page formats them in
  the item's unit. Requested, approved and actually issued quantities remain
  distinct.
- `return_pending` displays Awaiting inspection. Partial return is derived from
  verified balances, independently of the booking status.
- Overdue requires outstanding reusable equipment and a Philippine date later
  than the due date. An uninspected report does not stop overdue.
- A closed booking displays Returned only when issued returnable equipment is
  physically accounted for without loss resolution. Other closures display
  Completed, with loss outcomes visible per line.
- Latest verified return uses an inspection with physically received good or
  damaged quantities. A wholly not-received inspection is not a return date.
- Chemical usage/discarded values come from the active usage revision and never
  replenish available stock. Disposables do not acquire an invented return duty.
- Inspection history currently says "lab staff". The ordinary student read
  contracts do not expose staff profiles; exact actor names need a separately
  reviewed, owner-scoped projection rather than broader profile permissions.

## Trello impact

| Card | Change/evidence | Still required |
| --- | --- | --- |
| S4-13 | Request-based list; search/status/date filters; checkout, partial returns, inspections and chemical results; export removed | Integrated PR review and real-session acceptance; return action connects with S4-26 |
| S4-32 | Outstanding-aware overdue display in list/details, including reports awaiting inspection | Align Home summary counts and complete cross-workflow overdue acceptance |
| S4-14 / S4-19 | Edit and cancellation behavior retained; regression fixtures now cover the activity receipt | Existing completion status is not changed by this work |
| S4-26 | My requests remains the intended entry point for a student return report | Return form, submission and recovery are a separate implementation |
| S4-27 / S4-28 / S4-31 | Student consumes saved inspection, partial-return and chemical outcomes | Staff workflow UI and end-to-end feature acceptance stay open |
| S4-07 / S4-39 | Endpoint ownership/role/failure tests and browser coverage added | Final cross-workflow security and deployed release acceptance stay open |

The admin Returns/Records pages and S4-33 are unchanged. Trello has not been
edited by this implementation.

## Verification boundaries

Regression tests cover parent-request pagination, complete item summaries after
item-name search, failed/truncated reads, ownership and role checks, activity
quantity validation, overdue/closed-loss semantics, account switching, and
existing edit/cancellation/sign-in recovery. Desktop and mobile screenshots are
generated by `tests/browser/my-requests.spec.js`.

Hosted checks verified PostgREST request/search parsing and ordinary authenticated
SQL access to the existing lifecycle tables. The HTTP smoke read used a local
server diagnostic credential for Pending data only; it does not establish a real
student JWT/browser end-to-end run. Hosted permission checks ran in a rolled-back
transaction. No hosted records were changed.
