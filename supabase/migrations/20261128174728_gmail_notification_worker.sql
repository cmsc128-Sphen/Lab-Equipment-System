-- Service-only delivery claims and acknowledgements. No email is sent by SQL.
begin;

alter table public.notification_deliveries drop constraint notification_deliveries_provider_check;

alter table public.notification_deliveries add constraint notification_deliveries_provider_check
    check (provider in ('brevo', 'gmail'));

alter table public.notification_deliveries alter column provider set default 'gmail';

create or replace function les_private.claim_notification() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    delivery public.notification_deliveries%rowtype;
    current_email text;
    event_payload jsonb;
begin
    -- Serialize with duty changes. One row is claimed immediately before one send.
    perform pg_advisory_xact_lock(hashtextextended('les_staff_notification_assignment', 0));

    -- A crashed send may have succeeded remotely. Never blindly retry an expired lease.
    update public.notification_deliveries
    set status = 'uncertain', claim_token = null, claim_expires_at = null,
        last_error_code = 'CLAIM_EXPIRED'
    where provider = 'gmail' and status = 'sending' and claim_expires_at <= clock_timestamp();

    select d.* into delivery
    from public.notification_deliveries d
    join public.notification_events e on e.id = d.event_id
    join public.requests r on r.id = e.request_id
    join public.profiles p on p.id = d.recipient_profile_id
    join auth.users u on u.id = p.id
    where d.status in ('queued', 'failed') and d.next_attempt_at <= now()
        and d.attempt_count < 5
        and (d.provider = 'gmail' or (d.provider = 'brevo' and d.attempt_count = 0))
        and e.event_type in ('booking.submitted', 'booking.approved', 'booking.denied', 'booking.ready')
        and p.is_active and u.email_confirmed_at is not null and u.email is not null
        and not coalesce(u.is_anonymous, false)
        and (u.banned_until is null or u.banned_until <= now())
        and ((d.audience = 'staff' and p.role in ('admin', 'lab_aid') and p.is_on_duty)
            or (d.audience = 'student' and p.role = 'student' and r.requester_id = p.id))
    order by d.next_attempt_at, d.created_at, d.id
    limit 1 for update of d skip locked;

    if not found then return null; end if;

    select u.email into current_email from auth.users u where u.id = delivery.recipient_profile_id;

    update public.notification_deliveries
    set status = 'sending', provider = 'gmail', recipient_email = current_email,
        attempt_count = attempt_count + 1, last_attempt_at = clock_timestamp(),
        claim_token = gen_random_uuid(), claim_expires_at = clock_timestamp() + interval '3 minutes',
        last_error_code = null
    where id = delivery.id returning * into delivery;

    select e.payload into event_payload from public.notification_events e where e.id = delivery.event_id;

    return jsonb_build_object('id', delivery.id, 'claimToken', delivery.claim_token,
        'recipientEmail', delivery.recipient_email, 'attemptCount', delivery.attempt_count,
        'payload', event_payload);
end;
$$;

create or replace function les_private.finish_notification(
    p_id uuid, p_claim_token uuid, p_status text, p_message_id text default null,
    p_error_code text default null
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
    changed integer;
begin
    if p_status not in ('accepted', 'failed', 'uncertain', 'cancelled')
        or p_status is null
        or (p_status = 'accepted' and coalesce(length(trim(p_message_id)), 0) = 0)
        or (p_status <> 'accepted' and p_message_id is not null)
        or (p_status <> 'accepted' and p_error_code is null) then
        raise exception 'NOTIFICATION_INVALID_RESULT';
    end if;

    update public.notification_deliveries
    set status = p_status, claim_token = null, claim_expires_at = null,
        provider_message_id = p_message_id,
        accepted_at = case when p_status = 'accepted' then clock_timestamp() else null end,
        last_error_code = p_error_code,
        next_attempt_at = now() + make_interval(secs => least(3600, 60 * (2 ^ least(attempt_count, 6))::int))
    where id = p_id and claim_token = p_claim_token and status = 'sending'
        and provider = 'gmail' and claim_expires_at > clock_timestamp();

    get diagnostics changed = row_count;

    return changed = 1;
end;
$$;

revoke all on function les_private.claim_notification() from public, anon, authenticated, service_role;

revoke all on function les_private.finish_notification(uuid, uuid, text, text, text)
    from public, anon, authenticated, service_role;

grant execute on function les_private.claim_notification() to service_role;

grant execute on function les_private.finish_notification(uuid, uuid, text, text, text) to service_role;

create or replace function public.claim_notification() returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.claim_notification();
$$;

create or replace function public.finish_notification(
    p_id uuid, p_claim_token uuid, p_status text, p_message_id text default null,
    p_error_code text default null
) returns boolean
language sql security invoker set search_path = '' as $$
    select les_private.finish_notification(p_id, p_claim_token, p_status, p_message_id, p_error_code);
$$;

revoke all on function public.claim_notification() from public, anon, authenticated, service_role;

revoke all on function public.finish_notification(uuid, uuid, text, text, text)
    from public, anon, authenticated, service_role;

grant execute on function public.claim_notification() to service_role;

grant execute on function public.finish_notification(uuid, uuid, text, text, text) to service_role;

commit;
