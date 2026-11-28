-- Own-account staff duty and serialized notification assignment. No provider calls.
begin;
-- Explicit own-account duty changes and durable waiting staff-alert assignment.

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


-- Internal producer called only by the existing authenticated booking transactions.
-- Apply after the notification tables and before the connected booking functions.

create or replace function les_private.enqueue_booking_notification(
    p_request_id uuid,
    p_event_type text
) returns void
language plpgsql security invoker set search_path = '' as $$
declare
    booking public.requests%rowtype;
    expected_status text;
    event_audience text;
    saved_event_id uuid;
    item_snapshot jsonb;
    owner_email text;
begin
    expected_status := case p_event_type
        when 'booking.submitted' then 'pending'
        when 'booking.approved' then 'approved'
        when 'booking.denied' then 'denied'
        when 'booking.ready' then 'ready'
        else null
    end;

    if expected_status is null then
        raise exception 'BOOKING_NOTIFICATION_INVALID';
    end if;

    select * into booking
    from public.requests
    where id = p_request_id;

    if not found or booking.status <> expected_status then
        raise exception 'BOOKING_NOTIFICATION_INVALID';
    end if;

    event_audience := case when p_event_type = 'booking.submitted' then 'staff' else 'student' end;

    select coalesce(jsonb_agg(
        jsonb_build_object(
            'id', ri.id,
            'itemId', ri.item_id,
            'code', ri.item_code,
            'name', ri.item_name,
            'type', ri.item_type,
            'unit', ri.unit,
            'quantityScale', ri.quantity_scale,
            'requested', ri.qty_requested,
            'approved', ri.qty_approved,
            'returnPolicy', ri.return_policy
        ) order by ri.item_id
    ), '[]'::jsonb)
    into item_snapshot
    from public.request_items ri
    where ri.request_id = booking.id;

    -- Each current lifecycle event happens once per request. Replays reuse this key.
    insert into public.notification_events (
        event_type, request_id, occurrence_id, audience, payload
    ) values (
        p_event_type, booking.id, booking.id, event_audience,
        jsonb_build_object(
            'schemaVersion', 1,
            'eventType', p_event_type,
            'actorId', auth.uid(),
            'occurredAt', now(),
            'request', jsonb_build_object(
                'id', booking.id,
                'reference', booking.request_no,
                'requesterId', booking.requester_id,
                'borrower', booking.requester_snapshot,
                'subject', booking.subject,
                'purpose', booking.purpose,
                'pickupDate', booking.borrow_date,
                'returnDate', booking.return_date,
                'status', booking.status,
                'staffNotes', booking.staff_notes,
                'denialReason', booking.denial_reason,
                'reviewedBy', booking.reviewed_by,
                'reviewedAt', booking.reviewed_at,
                'items', item_snapshot
            )
        )
    )
    on conflict (event_type, occurrence_id) do nothing
    returning id into saved_event_id;

    if saved_event_id is null then
        return;
    end if;

    if event_audience = 'student' then
        -- Resolve the actual verified owner, not a browser or historical snapshot address.
        select u.email into owner_email
        from auth.users u
        where u.id = booking.requester_id
            and u.email_confirmed_at is not null
            and not coalesce(u.is_anonymous, false);

        if owner_email is null then
            raise exception 'BOOKING_NOTIFICATION_RECIPIENT_UNAVAILABLE';
        end if;

        insert into public.notification_deliveries (
            event_id, audience, recipient_profile_id, recipient_email
        ) values (
            saved_event_id, 'student', booking.requester_id, owner_email
        );
    else
        -- Serialize recipient selection with duty changes and waiting-alert assignment.
        perform pg_advisory_xact_lock(hashtextextended('les_staff_notification_assignment', 0));

        insert into public.notification_deliveries (
            event_id, audience, recipient_profile_id, recipient_email
        )
        select saved_event_id, 'staff', p.id, u.email
        from public.profiles p
        join auth.users u on u.id = p.id
        where p.role in ('admin', 'lab_aid')
            and p.is_active
            and p.is_on_duty
            and u.email_confirmed_at is not null
            and u.email is not null
            and not coalesce(u.is_anonymous, false)
            and (u.banned_until is null or u.banned_until <= now());

        if not found then
            -- The future duty/claim operation will assign this exact waiting row.
            insert into public.notification_deliveries (event_id, audience)
            values (saved_event_id, 'staff');
        end if;
    end if;
end;
$$;

-- An invoker helper with no caller grants cannot be used as an arbitrary mail API.
-- The existing private booking definers call it as their trusted owner.
revoke all on function les_private.enqueue_booking_notification(uuid, text)
    from public, anon, authenticated, service_role;


commit;
