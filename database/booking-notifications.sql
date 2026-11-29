-- Internal producer called only by the existing authenticated booking transactions.
-- Apply after the notification tables and before the connected booking functions.
begin;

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
