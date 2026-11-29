-- Explicit own-account duty changes and durable waiting staff-alert assignment.
begin;

create or replace function les_private.set_staff_duty(p_is_on_duty boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    actor_email text;
    waiting record;
    existing_delivery public.notification_deliveries%rowtype;
    placeholder_id uuid;
    assigned_count integer := 0;
    released_count integer := 0;
begin
    if p_is_on_duty is null then
        raise exception 'DUTY_INVALID';
    end if;

    if auth.uid() is null or coalesce(les_private.current_app_role(), '') not in ('admin', 'lab_aid') then
        raise exception 'DUTY_FORBIDDEN';
    end if;

    -- Same lock as new staff-alert production: no alert can miss a concurrent duty change.
    perform pg_advisory_xact_lock(hashtextextended('les_staff_notification_assignment', 0));

    select * into actor from public.profiles where id = auth.uid() for update;

    if not found or not actor.is_active or actor.role not in ('admin', 'lab_aid') then
        raise exception 'DUTY_FORBIDDEN';
    end if;

    select u.email into actor_email
    from auth.users u
    where u.id = actor.id and u.email_confirmed_at is not null
        and not coalesce(u.is_anonymous, false)
        and (u.banned_until is null or u.banned_until <= now());

    if actor_email is null then
        raise exception 'DUTY_FORBIDDEN';
    end if;

    update public.profiles set is_on_duty = p_is_on_duty where id = actor.id;

    if p_is_on_duty then
        for waiting in
            select d.id, d.event_id
            from public.notification_deliveries d
            where d.audience = 'staff' and d.status = 'queued' and d.recipient_profile_id is null
            order by d.created_at, d.id
            for update skip locked
        loop
            select * into existing_delivery
            from public.notification_deliveries d
            where d.event_id = waiting.event_id and d.recipient_profile_id = actor.id
            for update;

            if found then
                -- Reuse an unsent cancelled recipient row; the unique event/recipient key stays intact.
                if existing_delivery.status <> 'cancelled' then
                    continue;
                end if;

                update public.notification_deliveries
                set status = 'queued', recipient_email = actor_email,
                    next_attempt_at = now(), last_error_code = null
                where id = existing_delivery.id;

                update public.notification_deliveries set status = 'cancelled' where id = waiting.id;
            else
                update public.notification_deliveries
                set recipient_profile_id = actor.id, recipient_email = actor_email,
                    next_attempt_at = now(), last_error_code = null
                where id = waiting.id;
            end if;

            assigned_count := assigned_count + 1;
        end loop;
    else
        for waiting in
            select d.id, d.event_id
            from public.notification_deliveries d
            where d.audience = 'staff' and d.recipient_profile_id = actor.id
                and d.status in ('queued', 'failed')
            order by d.created_at, d.id
            for update skip locked
        loop
            if exists (
                select 1 from public.notification_deliveries d
                where d.event_id = waiting.event_id and d.id <> waiting.id
                    and d.status <> 'cancelled'
            ) then
                -- Another recipient/claim already covers this event; do not broadcast it again.
                update public.notification_deliveries
                set status = 'cancelled', last_error_code = 'STAFF_OFF_DUTY'
                where id = waiting.id;
            else
                select d.id into placeholder_id
                from public.notification_deliveries d
                where d.event_id = waiting.event_id and d.recipient_profile_id is null
                for update;

                if found then
                    update public.notification_deliveries
                    set status = 'queued', next_attempt_at = now(), last_error_code = null
                    where id = placeholder_id;

                    update public.notification_deliveries
                    set status = 'cancelled', last_error_code = 'STAFF_OFF_DUTY'
                    where id = waiting.id;
                else
                    update public.notification_deliveries
                    set recipient_profile_id = null, recipient_email = null, status = 'queued',
                        next_attempt_at = now(), last_error_code = null
                    where id = waiting.id;
                end if;
            end if;

            released_count := released_count + 1;
        end loop;
    end if;

    return jsonb_build_object(
        'profileId', actor.id,
        'isOnDuty', p_is_on_duty,
        'assignedNotifications', assigned_count,
        'releasedNotifications', released_count
    );
end;
$$;

revoke all on function les_private.set_staff_duty(boolean) from public, anon, authenticated, service_role;

grant execute on function les_private.set_staff_duty(boolean) to authenticated;

create or replace function public.set_staff_duty(p_is_on_duty boolean) returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.set_staff_duty(p_is_on_duty);
$$;

revoke all on function public.set_staff_duty(boolean) from public, anon, authenticated, service_role;

grant execute on function public.set_staff_duty(boolean) to authenticated;

commit;
