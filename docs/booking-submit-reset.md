# First booking submission connection reset (S4-05)

## Original evidence and remaining uncertainty

The reported first `POST /api/bookings` failed with Vite's `read ECONNRESET`.
The supplied screenshot records `11:46:55 PM`, the route and the error code. It
contains no dated server lifecycle logs, browser Network response or matching
submission trace. That evidence does not identify why the connection closed.
The historical `loadAccount` stash is absent from this clone and is not required
for the investigation.

A previous keep-alive exercise reported zero resets in 246 timed requests near
the five-second idle boundary on Node 26. That particular exercise did not
reproduce the problem; it does not exclude other timing or restart conditions.
Backend startup, file-watch restarts and cold starts remain hypotheses for the
original incident. Do not label them as its confirmed cause.

## Recovery behavior

The draft, submitted payload and database submission key remain together in
account-scoped local storage. A failed or non-JSON response leaves the outcome
unresolved. Select **Check request status** to deliberately replay the exact
payload with the same submission key; there is no automatic mutation retry or
new key on a transport failure. A saved booking returns its original reference
and actual status, including approval or disapproval after the response was lost.

Expired sessions offer **Sign in again**. If sign-out fails, visible feedback now
asks the student to retry and keeps the saved attempt. Re-authentication preserves
a readable unresolved attempt for the same account. Ordinary deliberate logout
still follows the existing clear-draft rule; this change does not redefine it.

## Correlated diagnostics added 2026-12-03

Each outbound attempt gets a fresh random `X-Request-ID`. It is a transport trace,
not the persistent submission key or authorization. The browser Network panel
and browser console contain that ID. Retries get new trace IDs while retaining
the same database submission key.

- Browser: `booking.http_started`, `booking.http_response`, or `booking.http_failed`.
- Vite terminal: `bookings.proxy_failed`, with a bounded error code and timestamp.
- API terminal: `bookings.http_started` before parsing/authentication, followed by
  `bookings.http_finished` or `bookings.http_interrupted`.
- RPC outcome: `bookings.submit_started`, `bookings.submit_completed`,
  `bookings.submit_rejected`, or `bookings.submit_failed`, with the same trace ID.
- Process startup/listening/stopping logs include PID and timestamp to distinguish
  server restarts. A process killed abruptly may not emit a shutdown log.

Only UUID-shaped client trace headers are accepted into API logs. The proxy
replaces invalid trace values with `untracked` and only logs allowed error codes.
The diagnostics do not log payloads, emails, tokens, submission keys or raw error
objects. HTTP completion alone does not prove a database commit: use the guarded
RPC outcome and same-key replay to establish the saved result.

When the incident recurs, collect the matching browser request status/trace ID,
Vite proxy line, API lifecycle and RPC lines, and whether a server file was saved.
An interrupted socket means the result is unknown. No API arrival log could mean
the request never reached that process, but missing logs alone are not proof.

## Verification

`node --test server/test/bookingDiagnostics.test.js` exercises real local HTTP and
the actual Vite proxy with the actual client adapter. It deliberately drops an
upstream socket after an in-memory save, stops the upstream listener, then brings
it back. The observed proxy failures are `ECONNRESET` and `ECONNREFUSED`, both HTTP
502 in this environment. A deliberate retry preserves the payload and returns the
same reference and reviewed status. The in-memory idempotency model does not
prove hosted database concurrency or reproduce the original incident's cause.

The same tests check header correlation, rejection of unsafe trace text, secret
redaction and premature response closure. They need the installed client Vite
package as well as server dependencies, and make no hosted API or SMTP calls.

`tests/browser/recovery.spec.js` covers response loss, reopening, a non-JSON
success status, a proxy 502, reviewed-status replay, blocked draft storage, and
expired-session recovery including a failed sign-out and successful retry. Auth
and API responses are controlled in this browser suite. It does not verify the
full production AuthProvider or actual Supabase Auth lifecycle.

## Card status

Recovery and diagnostics can be reviewed independently. Keep S4-05 open for the
original incident's correlated evidence and teammate acceptance. Controlled
failure injection establishes tested recovery, not a confirmed historical fix.
