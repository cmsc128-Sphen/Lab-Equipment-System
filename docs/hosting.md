# Local development and web deployment

The deployment target is **Cloudflare Workers Static Assets for the frontend**,
**Railway for Express and the email worker**, and the existing **Supabase project
for database/Auth**. Gmail booking notifications use the HTTPS API with OAuth.

Deployment addresses:

- Frontend: https://les-frontend.jdvalentin6.workers.dev
- API: https://les-api-production-5631b3d1.up.railway.app

Initial live checks (2026-12-06): Railway deployment succeeded; direct and
Cloudflare-proxied API health returned 200; unauthenticated `/api/auth/me`
returned 401 JSON; `/login` and `/reset-password` deep links returned 200.
The Supabase health endpoint reported reachable with `database: not_checked`;
this does not verify schema migrations or authenticated business workflows.
The deployed email worker was enabled after checking the queue on 2026-12-06.
Railway verified the Gmail OAuth sender and processed the queued staff booking
alert on its first attempt; Gmail returned a message ID and the database saved
`accepted`. Inbox arrival still requires recipient confirmation. Older
`uncertain` deliveries remain held and were not manually retried.
Supabase redirect configuration and end-to-end confirmation/recovery still
need verification against the live frontend address.

## Local development

Use Node.js 22.12 or newer. Install the three locked dependency sets from the
repository root:

```bash
npm ci
npm ci --prefix client
npm ci --prefix server
```

Copy `client/.env.example` to `client/.env`, and `server/.env.example` to
`server/.env`. Keep real values out of Git. The root `.env` is not used.

The client needs the Supabase project URL and publishable/legacy anon key. The
server needs its Supabase URL and publishable key for user-scoped requests. The
server secret and Google credentials are needed only for enabled email delivery.
Keep `EMAIL_WORKER_ENABLED=false` until sender authorization is complete.

Run these in two terminals:

```bash
npm run dev:server
npm run dev:client
```

Open `http://localhost:5173`. Vite forwards `/api` to port 3000. The same
frontend code uses `/api` when hosted; no backend origin is compiled into it.

For a production-build preview using the actual Cloudflare local runtime:

```bash
# Keep the local Express server running on port 3000.
npm run preview:web
```

Open `http://127.0.0.1:8787`. This preview builds the client and explicitly points
its API handler to `http://127.0.0.1:3000`. Add this preview origin to
`CLIENT_ORIGINS` if testing direct cross-origin access as well. Recovery links
requested from this preview need the matching Supabase redirect entry.

Run the shared verification command before pushing:

```bash
npm run check
```

It includes unit/API/database checks, hosting proxy/preflight tests, lint, build,
an actual local workerd routing check, and browser regression tests. The workerd
check uses its own mock backend, not live Supabase or Gmail. Separately run
`npm run test:concurrency` for isolated PostgreSQL races.

## Gmail sender authorization

This authorizes one project mailbox; it does not add Google login to student or
staff accounts. Existing Supabase login, roles and recovery remain unchanged.

1. In Google Cloud, enable **Gmail API** for the chosen project.
2. Configure **Google Auth Platform → Branding / Audience**. For a personal Gmail
   mailbox, use External and add that sender as a test user while in Testing.
3. Under **Clients**, create an OAuth **Web application** client. Register the
   exact redirect `http://127.0.0.1:8085/oauth/callback`. No JavaScript origin is
   needed for this server-side sender flow.
4. Set `EMAIL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and
   `GOOGLE_REDIRECT_URI` in `server/.env`.
5. Run:

   ```bash
   npm --prefix server run email:authorize
   ```

   Open the displayed consent link and authorize the configured sender mailbox.
   The helper checks state, PKCE, Gmail-send scope and the verified email address,
   then writes `GOOGLE_REFRESH_TOKEN` directly into the ignored `server/.env`.
   It never prints the token or sends a message. Its callback listens only on
   local loopback and closes after completion or a 15-minute timeout. If the
   callback cannot be reached after that, rerun the command and use its new
   authorization link; an old callback cannot resume the expired flow.
6. Verify without sending:

   ```bash
   npm --prefix server run email:verify
   ```

7. After verification and intentional deployment setup, enable the worker with
   `EMAIL_WORKER_ENABLED=true`. It will process eligible **real queued mail**.

The requested scopes are Gmail send plus OpenID/email for checking the sender;
the app does not request inbox-read or delete access. An external OAuth app in
**Testing** generally receives refresh tokens expiring after seven days for
Gmail scopes. Complete Google's publishing/verification steps applicable to
your app and authorize again before relying on long-lived deployment. Tokens
can also be revoked, including after sender password changes; reauthorize if
verification fails. Do not reuse an app password: it is no longer read.

## Railway backend

The root `railway.json` selects `server/Dockerfile`. Keep the Railway source/root
directory at the **repository root**, since the Docker build copies `server/`.
The image installs production dependencies, runs as the Node user, excludes
local environment/credential files and starts `node index.js` without watch mode.
It listens on `0.0.0.0` and the runtime `PORT` (default 8000 in the image).

The `les-api` service uses the existing `considerate-elegance` project. The old
Lab 1/Todo service was deleted with the owner's approval. The initial deployment
uses a local CLI upload; automatic Git deployments are not connected yet.
For Git-connected deployment, commit and push the reviewed hosting files first.
Set the service Dockerfile path to `server/Dockerfile`, root directory to `/`,
healthcheck to `/health`, and draining time to 120 seconds. The Free plan requires
sleep mode. Railway has deprecated `railway.json`; configure these service
settings directly rather than depending on that file being detected.

The optional `server/scripts/configure-railway.js` helper copies only the required
local server settings using Railway CLI stdin. It requires explicit project,
environment and service IDs, suppresses provider output containing values, and
leaves sending disabled. Never upload `server/.env` as a source file.

Set these Railway variables (copy secrets locally, never into chat or Git):

| Variable | Value |
| --- | --- |
| `SUPABASE_URL` | Existing Supabase project origin |
| `SUPABASE_PUBLISHABLE_KEY` | Public/legacy anon project key |
| `SUPABASE_SECRET_KEY` | Server-only secret for durable mail processing |
| `EMAIL` | Authorized project sender mailbox |
| `GOOGLE_CLIENT_ID` | Same authorized Google client |
| `GOOGLE_CLIENT_SECRET` | Server-only OAuth client secret |
| `GOOGLE_REFRESH_TOKEN` | Authorized sender token saved by the local helper |
| `EMAIL_WORKER_ENABLED` | `false` during initial checks, then intentionally `true` |
| `EMAIL_APP_URL` | Exact deployed Cloudflare HTTPS origin |
| `CLIENT_ORIGINS` | Exact Cloudflare origin; optionally comma-separated local origins |
| `PICKUP_INSTRUCTIONS` | Actual laboratory collection instructions |

Generate a Railway HTTPS domain. Check `/health`; then check
`/api/health/supabase`. The first confirms the HTTP process, the second confirms
the database configuration. No migration is run automatically on startup.

The config allows 120 seconds between SIGTERM and SIGKILL so the worker can finish
an in-flight send/acknowledgement. Use one replica initially. A separate cron
service is unnecessary for the current plan. The 15-second outbox polls create
outbound traffic and ordinarily prevent idle sleep while enabled; this consumes
Railway resources. If the service is stopped/asleep, retries wait until it runs
again, and queued work stays in Supabase. Gmail HTTP calls use port 443 and do
not depend on Railway permitting SMTP.

## Cloudflare frontend

Use the committed `client/wrangler.jsonc`. It serves the built `client/dist`
assets and routes only `/api` paths through the small handler. All other page
navigation uses the React SPA fallback, including direct `/reset-password` links.
Bearer tokens and original command bodies/operation IDs are forwarded to the
configured API; the handler does not authorize users, cache API replies, follow
backend redirects or automatically replay writes. Express and database guards
remain authoritative. A cold-start/network failure returns JSON with an unknown
save warning so existing recovery can check the same operation.

1. Authenticate the local CLI if needed:

   ```bash
   cd client
   npx wrangler login
   ```

2. Verify the two public `VITE_SUPABASE_*` values in `client/.env` and deploy:

   ```bash
   # From the repository root
   npm run deploy:web
   ```

   The preflight rejects absent/example settings and server/service-role keys.
   No Supabase server secret or Google credential belongs on Cloudflare.
3. In the deployed Worker's **Settings → Variables and Secrets**, set the plain
   text `API_ORIGIN` to the Railway origin, e.g.
   `https://les-api-production.up.railway.app` (no `/api` suffix). It is a public
   service address, not a secret. Redeploy the setting as required by Cloudflare.
   `keep_vars` preserves dashboard variables on later CLI deployments.
4. Set Railway's `EMAIL_APP_URL` / `CLIENT_ORIGINS` to the resulting Cloudflare
   origin. For Git builds, select root directory `client`, build
   `npm run check:deploy-env && npm run build`, deploy `npx wrangler deploy`, and
   define the two public Vite variables in the build environment.

The Worker remains deployable without `API_ORIGIN`, but API calls deliberately
return `API_NOT_CONFIGURED` until it is set. That is a frontend-only deployment,
not a working complete website. A `.dev.vars` file is local-only; it does not
configure the live Worker.

## Supabase URLs and deployment acceptance

In Supabase **Authentication → URL Configuration**, set Site URL to the deployed
frontend origin and allow its exact `/login` and `/reset-password` URLs. Retain
the localhost and optional 127.0.0.1 preview equivalents needed for development.
The frontend and local app can use the same Supabase project and real data.
Hosted API/worker deployment does not require duplicating accounts or moving the
database. Check pending SQL migrations separately before exercising new features.

Before claiming the website is fully deployed, verify:

- Cloudflare `/api/health` reaches Railway and unknown API paths return JSON.
- Signup confirmation and password recovery open the deployed page, and refresh
  of student/staff deep links works.
- Student/staff accounts still receive their own permitted routes/data; the
  hosted booking flow persists through refresh.
- Controlled Gmail API sender verification succeeds, then a specifically
  authorized test message/booking event reaches the intended inbox once.
- No-duty retention/reassignment and an interrupted/restarted worker preserve
  queue semantics. Provider acceptance alone does not prove inbox delivery.

Official references: [Cloudflare SPA routing](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/),
[Worker API routing](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/),
[Railway config](https://docs.railway.com/config-as-code),
[Gmail sending](https://developers.google.com/workspace/gmail/api/guides/sending),
[Google server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server),
[refresh-token expiry](https://developers.google.com/identity/protocols/oauth2#expiration),
[Supabase redirects](https://supabase.com/docs/guides/auth/redirect-urls).
