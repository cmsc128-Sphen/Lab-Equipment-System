# First booking submission connection reset

## Symptom

The first `POST /api/bookings` attempt was reported to hit `ECONNRESET`.

## Evidence available

The original report retained no browser Network entry, Vite terminal line, or server log.
The stashed `loadAccount` changes referenced by the card are absent from this checkout.

## What was ruled out

The project lead tested a keep-alive reuse race between Vite's proxy and Express
against the real `server/app.js` on Node 26. There were 0 resets in 246 timed reuse
attempts around the 5-second idle timeout, ruling out that race.

## Remaining suspects

The API may be restarting after a server file save (`npm run dev` uses `node --watch`),
or it may still be starting and have yet to listen. Vite can log `ECONNRESET` or
`ECONNREFUSED` and send the browser an empty HTTP 502 response with `text/plain`.

## Client recovery

The client keeps the draft, the submitted payload, and its submission key. For
an uncoded 502, 503, or 504, it says the booking service may be restarting and
asks the student to wait a moment, then select **Check request status**.
That action resends the original payload with the same key. If the request was
saved, the server and database return its original reference and current status.
The client replays only when the student selects the button and reuses the key every time.

## Evidence to capture next time

- The Vite proxy error line and its timestamp.
- Nearby server lines for `[INFO] bookings.submit_started`, `[INFO] bookings.submit_completed`,
  and `[ERROR] bookings.submit_failed`, where present.
- The POST status and response from the browser's Network panel.
- Whether a server file was saved just before the error.

## Status

Cause unconfirmed.
