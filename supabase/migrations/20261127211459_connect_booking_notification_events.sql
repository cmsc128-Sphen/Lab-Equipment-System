-- Connect outbox creation to existing guarded booking transactions. No backfill or email sends.
begin;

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



-- Additive booking review API. No table-wide write grants and no seed data.
-- Requires notification tables and booking-notifications.sql before this connected version.

create or replace function les_private.review_booking(
    p_request_id uuid, p_expected_updated_at timestamptz, p_action text,
    p_allocations jsonb, p_staff_notes text, p_denial_reason text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    booking public.requests%rowtype;
    line record;
    stock public.items%rowtype;
    approved_quantity bigint;
    operation uuid := gen_random_uuid();
begin
    -- This private definer is needed to write the request, stock, and ledger atomically.
    -- Every entry checks the authenticated actor against verified database records.
    if auth.uid() is null or coalesce(les_private.current_app_role(), '') not in ('admin', 'lab_aid') then
        raise exception 'BOOKING_FORBIDDEN';
    end if;

    select * into actor from public.profiles where id = auth.uid() and is_active for share;

    if not found or actor.role not in ('admin', 'lab_aid') then
        raise exception 'BOOKING_FORBIDDEN';
    end if;

    if p_action is null or p_action not in ('approved', 'denied', 'ready')
        or p_expected_updated_at is null or p_staff_notes is null or length(p_staff_notes) > 2000
        or length(coalesce(p_denial_reason, '')) > 2000 then
        raise exception 'BOOKING_INVALID';
    end if;

    select * into booking from public.requests where id = p_request_id for update;

    if not found then
        raise exception 'BOOKING_NOT_FOUND';
    end if;

    if booking.updated_at <> p_expected_updated_at
        or (p_action in ('approved', 'denied') and booking.status <> 'pending')
        or (p_action = 'ready' and booking.status <> 'approved') then
        raise exception 'BOOKING_CONFLICT';
    end if;

    if p_action = 'denied' and length(trim(coalesce(p_denial_reason, ''))) = 0 then
        raise exception 'BOOKING_REASON_REQUIRED';
    end if;

    if p_action = 'approved' then
        if jsonb_typeof(p_allocations) is distinct from 'array' then
            raise exception 'BOOKING_INVALID';
        end if;

        if jsonb_array_length(p_allocations) <> (select count(*) from public.request_items where request_id = booking.id)
            or jsonb_array_length(p_allocations) = 0 then
            raise exception 'BOOKING_INVALID';
        end if;

        if exists (
            select 1 from jsonb_array_elements(p_allocations) a
            where jsonb_typeof(a) is distinct from 'object'
                or jsonb_typeof(a->'quantity') is distinct from 'number'
                or coalesce(a->>'quantity', '') !~ '^[0-9]{1,16}$'
                or not exists (select 1 from public.request_items ri where ri.request_id = booking.id and ri.id::text = a->>'id')
        ) or (select count(distinct a->>'id') from jsonb_array_elements(p_allocations) a) <> jsonb_array_length(p_allocations) then
            raise exception 'BOOKING_INVALID';
        end if;

        if not exists (select 1 from jsonb_array_elements(p_allocations) a where (a->>'quantity')::bigint > 0) then
            raise exception 'BOOKING_ALLOCATION_REQUIRED';
        end if;

        -- All reviewers lock shared stock in the same order before testing availability.
        perform i.id from public.items i
        join public.request_items ri on ri.item_id = i.id
        where ri.request_id = booking.id order by i.id for update of i;

        for line in select ri.*, (a->>'quantity')::bigint as allocation
            from public.request_items ri
            join jsonb_array_elements(p_allocations) a on a->>'id' = ri.id::text
            where ri.request_id = booking.id order by ri.item_id
        loop
            approved_quantity := line.allocation;

            select * into stock from public.items where id = line.item_id;

            if approved_quantity > line.qty_requested or approved_quantity > stock.available
                or (line.unit = 'pcs' and approved_quantity % 100 <> 0)
                or (approved_quantity > 0 and (not stock.is_active or not exists (
                    select 1 from public.categories c where c.id = stock.category_id and c.is_active
                ))) then
                raise exception 'BOOKING_STOCK_CHANGED';
            end if;

            update public.request_items set qty_approved = approved_quantity where id = line.id;

            if approved_quantity > 0 then
                update public.items set available = available - approved_quantity,
                    reserved = reserved + approved_quantity where id = stock.id returning * into stock;

                insert into public.stock_movements (
                    item_id, item_code, request_id, actor_id, actor_name, type,
                    delta, after_stock, reason, operation_id
                ) values (
                    stock.id, stock.code, booking.id, actor.id, actor.first_name || ' ' || actor.last_name, 'reserve',
                    jsonb_build_object('available', -approved_quantity, 'reserved', approved_quantity),
                    jsonb_build_object('total', stock.total, 'available', stock.available, 'reserved', stock.reserved,
                        'checked_out', stock.checked_out, 'unusable', stock.unusable),
                    'Booking approval ' || booking.request_no, operation
                );
            end if;
        end loop;
    end if;

    update public.requests set status = p_action,
        staff_notes = case when p_action = 'ready' then staff_notes else p_staff_notes end,
        denial_reason = case when p_action = 'denied' then trim(p_denial_reason) else null end,
        email_decision = false,
        reviewed_by = case when p_action = 'ready' then reviewed_by else actor.id end,
        reviewed_at = case when p_action = 'ready' then reviewed_at else now() end
    where id = booking.id;

    -- Queue from the committed state/allocations in this same transaction, including direct RPC calls.
    perform les_private.enqueue_booking_notification(booking.id, 'booking.' || p_action);
end;
$$;

revoke all on function les_private.review_booking(uuid, timestamptz, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function les_private.review_booking(uuid, timestamptz, text, jsonb, text, text) to authenticated;

create or replace function public.review_booking(
    p_request_id uuid, p_expected_updated_at timestamptz, p_action text,
    p_allocations jsonb, p_staff_notes text, p_denial_reason text
) returns void
language sql security invoker set search_path = '' as $$
    select les_private.review_booking(p_request_id, p_expected_updated_at, p_action,
        p_allocations, p_staff_notes, p_denial_reason);
$$;

revoke all on function public.review_booking(uuid, timestamptz, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.review_booking(uuid, timestamptz, text, jsonb, text, text) to authenticated;



-- Apply after schema, notification tables, booking-notifications.sql and admin-bookings.sql.
-- Saves one Pending request and its lines in a single transaction. Stock is not reserved here.

create or replace function les_private.submit_booking(
    p_submission_key uuid, p_subject text, p_purpose text,
    p_borrow_date date, p_return_date date, p_items jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    actor_email text;
    booking public.requests%rowtype;
    today date := (now() at time zone 'Asia/Manila')::date;
    line jsonb;
    stock public.items%rowtype;
    quantity bigint;
    normalized_items jsonb;
    saved_items jsonb;
begin
    -- Definer rights are needed because students have no table write grants.
    -- Owner, status and snapshots come from verified records, never from the caller.
    if auth.uid() is null or les_private.current_app_role() is distinct from 'student' then
        raise exception 'BOOKING_FORBIDDEN';
    end if;

    select * into actor from public.profiles where id = auth.uid() and is_active for share;

    select email into actor_email from auth.users where id = auth.uid();

    if not found or actor.id is null or actor.role <> 'student' then
        raise exception 'BOOKING_FORBIDDEN';
    end if;

    if p_submission_key is null then
        raise exception 'BOOKING_INVALID';
    end if;

    if length(trim(coalesce(p_subject, ''))) not between 1 and 200
        or length(trim(coalesce(p_purpose, ''))) not between 1 and 2000 then
        raise exception 'BOOKING_DETAILS_INVALID';
    end if;

    if p_borrow_date is null or p_return_date is null
        or not isfinite(p_borrow_date) or not isfinite(p_return_date)
        or p_return_date < p_borrow_date then
        raise exception 'BOOKING_DATES_INVALID';
    end if;

    if jsonb_typeof(p_items) is distinct from 'array' then
        raise exception 'BOOKING_ITEMS_INVALID';
    end if;

    if jsonb_array_length(p_items) not between 1 and 100
        or exists (
            select 1 from jsonb_array_elements(p_items) a
            where jsonb_typeof(a) is distinct from 'object'
                or coalesce(a->>'inventoryId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                or jsonb_typeof(a->'quantity') is distinct from 'number'
                or coalesce(a->>'quantity', '') !~ '^[1-9][0-9]{0,15}$'
        )
        or (select count(distinct lower(a->>'inventoryId')) from jsonb_array_elements(p_items) a) <> jsonb_array_length(p_items) then
        raise exception 'BOOKING_ITEMS_INVALID';
    end if;

    select jsonb_agg(jsonb_build_object('inventoryId', (a->>'inventoryId')::uuid,
        'quantity', (a->>'quantity')::bigint) order by (a->>'inventoryId')::uuid)
    into normalized_items from jsonb_array_elements(p_items) a;

    if exists (select 1 from jsonb_array_elements(normalized_items) a
        where (a->>'quantity')::bigint > 9007199254740991) then
        raise exception 'BOOKING_ITEMS_INVALID';
    end if;

    -- Serialize retries of the same student's draft, including concurrent first submissions.
    -- Hash collisions only serialize unrelated drafts; they cannot mix ownership or data.
    perform pg_advisory_xact_lock(hashtextextended(actor.id::text || ':' || p_submission_key::text, 0));

    select * into booking from public.requests
    where requester_id = actor.id and submission_key = p_submission_key;

    if found then
        select jsonb_agg(jsonb_build_object('inventoryId', ri.item_id, 'quantity', ri.qty_requested)
            order by ri.item_id) into saved_items
        from public.request_items ri where ri.request_id = booking.id;

        if booking.subject <> trim(p_subject) or booking.purpose <> trim(p_purpose)
            or booking.borrow_date <> p_borrow_date or booking.return_date <> p_return_date
            or saved_items is distinct from normalized_items then
            raise exception 'BOOKING_SUBMISSION_CONFLICT';
        end if;

        -- A genuine retry succeeds even if its dates have passed or staff reviewed it already.
        return jsonb_build_object('id', booking.id, 'reference', booking.request_no,
            'status', booking.status, 'createdAt', booking.created_at, 'replayed', true);
    end if;

    if p_borrow_date < today then
        raise exception 'BOOKING_DATES_INVALID';
    end if;

    insert into public.requests (
        requester_id, requester_snapshot, subject, purpose, borrow_date, return_date, status, submission_key
    ) values (
        actor.id,
        jsonb_build_object('id_number', actor.id_number, 'name', actor.first_name || ' ' || actor.last_name,
            'email', actor_email, 'requester_type', coalesce(actor.requester_type, 'undergraduate')),
        trim(p_subject), trim(p_purpose), p_borrow_date, p_return_date, 'pending', p_submission_key
    )
    returning * into booking;

    -- Pending requests do not reserve stock; this check is advisory and staff approval rechecks it.
    for line in select a from jsonb_array_elements(normalized_items) a order by (a->>'inventoryId')::uuid
    loop
        quantity := (line->>'quantity')::bigint;

        select * into stock from public.items where id = (line->>'inventoryId')::uuid for share;

        if not found or not stock.is_active then
            raise exception 'BOOKING_ITEM_UNAVAILABLE';
        end if;

        perform c.id from public.categories c where c.id = stock.category_id and c.is_active for share;

        if not found then
            raise exception 'BOOKING_ITEM_UNAVAILABLE';
        end if;

        if stock.unit = 'pcs' and quantity % 100 <> 0 then
            raise exception 'BOOKING_ITEMS_INVALID';
        end if;

        if quantity > stock.available then
            raise exception 'BOOKING_STOCK_EXCEEDED';
        end if;

        insert into public.request_items (
            request_id, item_id, item_code, item_name, item_type, unit, return_policy, qty_requested
        ) values (
            booking.id, stock.id, stock.code, stock.name, stock.type, stock.unit, stock.return_policy, quantity
        );
    end loop;

    -- Outbox failure rolls back the booking and its lines too; replay returns before this point.
    perform les_private.enqueue_booking_notification(booking.id, 'booking.submitted');

    return jsonb_build_object('id', booking.id, 'reference', booking.request_no,
        'status', booking.status, 'createdAt', booking.created_at, 'replayed', false);
end;
$$;

revoke all on function les_private.submit_booking(uuid, text, text, date, date, jsonb) from public, anon, authenticated;
grant execute on function les_private.submit_booking(uuid, text, text, date, date, jsonb) to authenticated;

create or replace function public.submit_booking(
    p_submission_key uuid, p_subject text, p_purpose text,
    p_borrow_date date, p_return_date date, p_items jsonb
) returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.submit_booking(p_submission_key, p_subject, p_purpose,
        p_borrow_date, p_return_date, p_items);
$$;

revoke all on function public.submit_booking(uuid, text, text, date, date, jsonb) from public, anon, authenticated;
grant execute on function public.submit_booking(uuid, text, text, date, date, jsonb) to authenticated;


commit;
