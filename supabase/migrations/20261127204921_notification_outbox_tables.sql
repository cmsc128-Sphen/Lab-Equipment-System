-- Notification foundation only: no booking hooks, dispatcher, provider calls or backfill.
-- Requires database/schema.sql and its private role/timestamp helpers.
begin;

create table public.notification_events (
    id uuid primary key default gen_random_uuid(),
    event_type text not null check (
        event_type in (
            'booking.submitted',
            'booking.approved',
            'booking.denied',
            'booking.ready',
            'return.submitted'
        )
    ),
    request_id uuid not null references public.requests(id) on delete restrict,
    -- Stable source operation/return ID supplied by the trusted producer, reused on retry.
    occurrence_id uuid not null,
    audience text not null check (audience in ('student', 'staff')),
    payload jsonb not null default '{}'::jsonb check (
        jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 100000
    ),
    created_at timestamptz not null default now(),
    unique (event_type, occurrence_id),
    check (
        (event_type in ('booking.submitted', 'return.submitted') and audience = 'staff')
        or (event_type in ('booking.approved', 'booking.denied', 'booking.ready') and audience = 'student')
    ),
    unique (id, audience)
);

create table public.notification_deliveries (
    id uuid primary key default gen_random_uuid(),
    event_id uuid not null,
    audience text not null check (audience in ('student', 'staff')),
    recipient_profile_id uuid references public.profiles(id) on delete restrict,
    -- Resolved by trusted code from the verified Auth identity, never a browser-supplied address.
    recipient_email text check (
        length(recipient_email) <= 320 and recipient_email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
    ),
    status text not null default 'queued' check (
        status in ('queued', 'sending', 'accepted', 'delivered', 'failed', 'uncertain', 'cancelled')
    ),
    attempt_count integer not null default 0 check (attempt_count >= 0),
    next_attempt_at timestamptz not null default now(),
    last_attempt_at timestamptz,
    claim_token uuid,
    claim_expires_at timestamptz,
    provider text not null default 'brevo' check (provider = 'brevo'),
    provider_message_id text check (length(trim(provider_message_id)) between 1 and 1000),
    last_error_code text check (last_error_code ~ '^[A-Z0-9_]{1,100}$'),
    accepted_at timestamptz,
    delivered_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    foreign key (event_id, audience) references public.notification_events(id, audience) on delete restrict,
    unique (event_id, recipient_profile_id),
    check (
        (recipient_profile_id is null and recipient_email is null
            and audience = 'staff' and status in ('queued', 'cancelled'))
        or (recipient_profile_id is not null and recipient_email is not null)
    ),
    check (
        (status = 'sending' and claim_token is not null and claim_expires_at is not null
            and last_attempt_at is not null and claim_expires_at > last_attempt_at)
        or (status <> 'sending' and claim_token is null and claim_expires_at is null)
    ),
    check (
        (attempt_count = 0 and last_attempt_at is null)
        or (attempt_count > 0 and last_attempt_at is not null)
    ),
    check (
        status not in ('sending', 'accepted', 'delivered', 'failed', 'uncertain')
        or attempt_count > 0
    ),
    check (
        status not in ('accepted', 'delivered')
        or (provider_message_id is not null and accepted_at is not null)
    ),
    check (
        (status = 'delivered' and delivered_at is not null)
        or (status <> 'delivered' and delivered_at is null)
    ),
    check (delivered_at is null or delivered_at >= accepted_at)
);

-- One waiting placeholder per event. Later claiming updates this row rather than inserting another.
create unique index notification_deliveries_unassigned_idx
    on public.notification_deliveries(event_id)
    where recipient_profile_id is null;

create unique index notification_deliveries_provider_message_idx
    on public.notification_deliveries(provider, provider_message_id)
    where provider_message_id is not null;

create index notification_events_request_idx
    on public.notification_events(request_id, created_at desc, id);

create index notification_deliveries_due_idx
    on public.notification_deliveries(next_attempt_at, id)
    where recipient_profile_id is not null and status in ('queued', 'failed');

create index notification_deliveries_waiting_staff_idx
    on public.notification_deliveries(created_at, id)
    where recipient_profile_id is null and status = 'queued';

create index notification_deliveries_claim_expiry_idx
    on public.notification_deliveries(claim_expires_at, id)
    where status = 'sending';

create index notification_deliveries_recipient_idx
    on public.notification_deliveries(recipient_profile_id, created_at desc, id);

create function les_private.prevent_notification_event_changes() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
    raise exception using errcode = '23514',
        message = 'Notification events are immutable. Record a new event for a new occurrence.';
end;
$$;

revoke all on function les_private.prevent_notification_event_changes() from public, anon, authenticated;

create trigger notification_events_immutable before update or delete on public.notification_events
for each row execute function les_private.prevent_notification_event_changes();

create trigger notification_deliveries_updated before update on public.notification_deliveries
for each row execute function les_private.set_updated_at();

alter table public.notification_events enable row level security;

alter table public.notification_deliveries enable row level security;

revoke all on public.notification_events, public.notification_deliveries from public, anon, authenticated, service_role;

-- Staff can inspect delivery state. Students get no provider/recipient metadata access.
grant select on public.notification_events, public.notification_deliveries to authenticated;

create policy notification_events_staff_read on public.notification_events
for select to authenticated using (
    (select les_private.current_app_role()) in ('admin', 'lab_aid')
);

create policy notification_deliveries_staff_read on public.notification_deliveries
for select to authenticated using (
    (select les_private.current_app_role()) in ('admin', 'lab_aid')
);

-- Reserved for trusted producers/worker. No public write RPC is introduced here.
grant select, insert on public.notification_events to service_role;

grant select, insert, update on public.notification_deliveries to service_role;

comment on column public.notification_events.occurrence_id is
    'Stable source operation ID (or return ID); the producer must reuse it for retries. No random replacement on replay.';

comment on column public.notification_events.payload is
    'Immutable template data snapshot, including original units and scaled quantities; no tokens, credentials or provider response bodies.';

comment on column public.notification_deliveries.status is
    'accepted means provider-accepted, not inbox-delivered. uncertain must be reconciled before a resend.';

comment on table public.notification_deliveries is
    'Worker claims and duty eligibility checks require future guarded operations. Table constraints alone do not implement dispatch or recipient authorization.';

commit;
