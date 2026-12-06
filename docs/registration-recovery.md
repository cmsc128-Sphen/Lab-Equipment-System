# Verified registration and ID recovery (S4-01)

## Behavior

Self-service signup still requires an exact `@up.edu.ph` email and validated ID,
first name and last name. Roles, activation and duty values from signup metadata
are ignored. New profiles are students and require no staff approval.

Signup now stores a private pending identity instead of immediately claiming the
unique `profiles.id_number`. Two unverified signups can request the same ID;
neither reserves it. Email confirmation attempts to create the final profile.
The existing unique ID constraint arbitrates verified claims atomically.

If another verified profile already owns the ID, confirmation still succeeds.
The new account remains without application access and sees **Finish your
registration** on the login page. It can correct its own pending ID, but cannot
move another user's ID, choose a role, change an already completed identity or
reactivate a disabled profile. A correct ID which truly conflicts with an
existing verified identity requires staff investigation; recovery does not
assume the newly verified email proves ownership of that university ID.

The first signup's names and requested ID are captured privately. Subsequent
user-metadata changes do not silently replace that captured identity or grant
permissions. Completed profiles remain authoritative, including administrator
changes to roles and activation. A verified account whose provisioning was
deferred can finish once eligible, for example after a temporary ban clears.

## Additive migration

Applied to the connected hosted project on 2026-12-02 after the four preceding
pickup/edit/cancellation migrations. For a new project, apply
`supabase/migrations/20261202145849_verified_registration_claims.sql` after
the preceding migrations. It changes the Auth provisioning trigger to run on
signup and email verification. The existing UP-domain trigger remains in place.
No Auth users, profiles, bookings or other history are deleted, and no email is
sent by the migration.

For legacy unverified **student** profiles, the migration:

1. Captures the original ID and names in `les_private.registration_claims`.
2. Gives the existing profile an internal `~pending~<Auth UUID>` ID, freeing the
   original university ID while preserving every UUID reference and snapshot.
3. Keeps the profile's existing activation flag. The stored-role helper denies
   application access while the pending claim is unresolved, even if email
   verification later succeeds with an ID conflict.
4. Restores or corrects the ID after verified recovery without rewriting role,
   activation, original creation time or historical requester snapshots.

Existing verified profiles and unverified staff profiles are untouched. The
internal `~pending~` ID prefix is reserved and cannot be requested through signup
or recovery. A pre-existing manually assigned ID colliding with an internal
placeholder causes migration rollback rather than deleting or overwriting data.

The migration locks Auth/profile writes while taking the legacy snapshot
and installing the new behavior. Review and apply it in a coordinated deployment
window, then deploy the matching frontend. Until the migration is installed,
the new recovery RPCs are unavailable and the old registration trigger remains
responsible for provisioning.

## Database interfaces and access

| RPC | Input | Result |
| --- | --- | --- |
| `registration_recovery` | None; authenticated identity comes from `auth.uid()` | `null` for no pending recovery, or `{status: 'id_conflict'|'needs_completion', idNumber}` for the caller only |
| `complete_registration` | `p_id_number` | `{status: 'complete'|'id_conflict'}` |

These are user-scoped Supabase calls; no new Express route, service key or target
user-ID argument is needed. The public wrappers use invoker rights and have
anonymous execution revoked. Private definers check stored email verification,
UP domain, ban status and the caller's pending claim. Private identity records
have RLS and no direct client or service-role table grants. Client profile writes
remain revoked. The existing role helper also excludes anonymous Auth accounts.

`complete_registration` serializes a given account's pending claim. The unique
profile ID constraint prevents two accounts from claiming one ID. Repeating a
completed call is harmless: it cannot change that identity again. On a lost
response, retry the account check or the same ID; a transport error is not proof
that provisioning failed. Once a profile exists, ordinary profile editing is
outside this recovery operation.

The signup snapshot contains identity fields, not authorization claims. Staff
roles continue to be assigned through trusted administration; do not put roles
in user metadata or expose the private provisioning helper as a client endpoint.

## Expired confirmation links

Login recognizes failed confirmation callbacks without displaying raw provider
error text. An expired/invalid confirmation, or a rejected unverified login,
offers **Resend confirmation email** after entering the UP email. It uses
Supabase Auth's signup resend operation and the current frontend's `/login`
redirect. The acknowledgement does not disclose whether an account exists and
does not establish inbox delivery. Provider rate limits still apply.

Keep **Confirm email** enabled in Supabase Auth and allow the frontend login
callback URL. Supabase Auth mail settings remain separate from Gmail business
booking notifications. Verification must remain enabled to enforce the intended
email-ownership gate; disabling it would allow auto-confirmed profiles at signup.

## Verification and remaining acceptance

`npm test` covers domain and field validation, competing pending identities,
verified collision/recovery, harmless repeats, captured metadata, no role
escalation, anonymous/unverified rejection, preserved verified/staff profiles,
legacy references, and activation changes before/after migration. The disposable
Postgres harness creates legacy fixtures immediately before applying this
migration so the actual transition is exercised. Its Auth table is a stub and
its SQL tests do not establish real multi-session Auth behavior.

`tests/browser/registration.spec.js` covers correction, account switching,
inactive-account handling, expired confirmations and deferred verified setup.
The browser suite mocks Auth/RPC and does not send mail or verify a hosted
migration. Existing booking, cancellation and inventory suites remain required.

Before marking the card Done in a deployed environment:

- Completed for the connected project on 2026-12-02: migration application,
  before/after preservation checks for stock, bookings, verified/staff profiles
  and legacy claims, and Supabase security advisors. Other projects still need
  their own migration preflight and verification.
- With controlled UP test accounts, verify normal confirmation, duplicate-email
  acknowledgement/resend, expired confirmation, and ID conflict correction.
- Test two separate verified Auth transactions claiming the same ID, plus
  repeated recovery requests, disabled/banned users and account switching.
- Confirm real verification-email inbox/spam receipt and actual Auth callback
  behavior separately from mocked tests. Never transfer a verified identity to
  make a test pass, and do not weaken verification, role or domain checks.

Hosted SQL checks also passed for unverified duplicate IDs, the first verified
claim, verified collision handling, own-account ID correction, and rejection of
signup role escalation. Synthetic users were rolled back; no test email was sent.
This checks database behavior through authenticated RPCs, not the actual Auth
HTTP signup/confirmation flow, inbox receipt or concurrent verified sessions.

The security advisor reports RLS without policies on the private claims table;
that is intentional, with direct client/service table grants revoked. The existing
[leaked-password protection warning](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection)
remains unchanged. Submission/registration abuse quotas remain S4-08 work.

References: [Supabase user data and Auth triggers](https://supabase.com/docs/guides/auth/managing-user-data),
[signup confirmation resend](https://supabase.com/docs/reference/javascript/auth-resend).
