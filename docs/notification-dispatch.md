# Gmail dispatch and shutdown (S4-35)

Current transport: **Gmail HTTPS API with Google OAuth**, hosted with Express on
**Railway**. The previous SMTP/app-password setup is historical. See
[hosting.md](hosting.md) for local sender authorization, Cloudflare/Railway
deployment, environment names and final acceptance. No new SQL migration is
needed to replace this transport; the durable provider identifier remains `gmail`.

Booking notifications are durable database outbox entries. The Express process
can run the worker internally; queued mail does not depend on a browser staying
open. Gmail business email is separate from Supabase Auth confirmation/recovery
email. Existing submitted, approved, denied and ready events are retained. There
is no new student return-submission event in the staff-handover workflow.

## Running the worker

Sending stays opt-in with `EMAIL_WORKER_ENABLED=true` in the **server**
environment. Keep `SUPABASE_SECRET_KEY`, `EMAIL`, `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET` and `GOOGLE_REFRESH_TOKEN` server-only.
Use the deployed HTTPS website origin in `EMAIL_APP_URL` in production, and set
the shared `PICKUP_INSTRUCTIONS`. See `server/.env.example` for the full names.

The internal worker polls every 15 seconds. Each poll processes at most 10
eligible deliveries sequentially and stops early at idle. Local overlapping
polls share the same running batch. Independent processes still use the
database's claim locks and tokens. Backoff and the five-attempt ceiling remain
database-owned; the worker never changes booking or stock state to retry mail.

A one-shot alternative is available from the repository root:

```bash
npm --prefix server run email:dispatch
```

With sending enabled this **sends real queued mail to eligible recipients**.
It runs one bounded batch, closes transport resources, and exits without opening an
HTTP server or exposing a public dispatch endpoint. Disabled sending exits
without claiming anything; configuration or claim/ack failure exits nonzero.
An acknowledged `failed`, `cancelled` or `uncertain` delivery is handled durable
work, not a process crash; inspect outbox state to assess delivery.

For a sleeping HTTP host, run this command as a separately scheduled job with
the same server secrets and correct environment, or host an always-running
worker. An in-process timer cannot run while its process is asleep. Use the
host's authenticated scheduler, not an unauthenticated public URL. Railway is
the selected host; its internal polling worker needs no separate scheduler for
this deployment. A batch has at most 10 messages; give any separately scheduled
job enough runtime for sequential HTTPS timeouts plus claim/ack calls.
If a host kills jobs earlier, use an appropriate smaller batch in deployment
configuration/code rather than assuming the full batch always finishes.

## Delivery and interruption semantics

| State | Meaning / action |
| --- | --- |
| queued | Saved, awaiting eligible assignment or a future claim |
| sending | A worker holds a time-limited claim; another worker cannot resend it |
| failed | Explicit retryable rejection/connection failure; database backoff applies, at most five attempts |
| accepted | Gmail API returned a message ID and that acknowledgement was saved; inbox receipt is not proven |
| uncertain | Acceptance may have occurred; hold for controlled reconciliation instead of blind resend |
| cancelled | Invalid payload/permanent rejection or an ineligible delivery; investigate as appropriate |

Failure after Gmail acceptance but before database acknowledgement stops the current batch.
The expired in-flight claim becomes uncertain on a later poll. It is not
automatically resent. Stable message IDs help investigation but do not guarantee
provider deduplication. Never change uncertain rows to queued blindly.

No-duty alerts stay durable until staff become eligible. Duty assignment and
eligibility rechecks remain in their existing guarded database functions.
Accepted mail cannot be recalled when staff later go off duty.

SIGTERM/SIGINT stops new claims, drains HTTP requests, then waits for any
in-flight HTTPS send and queue acknowledgement before reporting `server.stopped`.
Repeated shutdown requests reuse one cleanup operation. HTTP requests that do
not drain in 10 seconds are closed; this timer does not falsely report that
the email worker has finished. Configure the host's termination grace for OAuth/HTTPS
and database timeouts as well. A hard process kill still needs the durable
expired-claim recovery described above.

## Verification and remaining acceptance

Automated fixtures verify bounded batches/idle stopping, overlapping polls,
stop-during-send ordering, acknowledgement failure, explicit opt-in, redacted
configuration failures and HTTP/mail shutdown ordering. SQL tests cover service
permissions, eligible/current recipients, off-duty retention, claim tokens,
scheduled retry, expired sends held uncertain and acceptance without a delivered
timestamp. Existing concurrency checks cover duty assignment races.

These checks do not contact Gmail or the hosted database. No new email was sent
and no scheduler was deployed in this change. Prior user-confirmed Gmail receipt
and prior SMTP `verify()` are historical evidence, not a new deployment test.

S4-35 remains In Progress until Railway deployment and its real runtime,
cold start/sleep/restart, no-duty retention/reassignment, interrupted claims and
controlled recipient inbox checks are recorded. Require teammate review and an
identified integrated commit as well. S4-36/37/38 message acceptance remains
separate from this worker/runtime scope.
