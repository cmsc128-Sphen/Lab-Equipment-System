-- A cancelled or expired booking must not still send its review, approval or pickup emails.
begin;

create or replace function les_private.cancel_booking(
    p_request_id uuid, p_expected_updated_at timestamptz, p_action text, p_reason text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    booking public.requests%rowtype;
    line public.request_items%rowtype;
    stock public.items%rowtype;
    is_student boolean;
    reason text;
    kind text;
    movement_reason text;
    operation uuid;
    saved_version timestamptz;
    released integer := 0;
begin
    if auth.uid() is null then
        raise exception 'BOOKING_FORBIDDEN';
    end if;

    select * into actor from public.profiles where id = auth.uid() and is_active for share;

    if not found or actor.role not in ('student', 'admin', 'lab_aid')
        or les_private.current_app_role() is distinct from actor.role then
        raise exception 'BOOKING_FORBIDDEN';
    end if;

    is_student := actor.role = 'student';

    if p_action is null or p_action not in ('cancel', 'expire')
        or p_expected_updated_at is null or length(p_reason) > 2000 then
        raise exception 'BOOKING_INVALID';
    end if;

    if is_student and p_action = 'expire' then
        raise exception 'BOOKING_FORBIDDEN';
    end if;

    -- Future pickup must lock this same request row and check its status so it cannot issue released stock.
    select * into booking from public.requests
    where id = p_request_id and (not is_student or requester_id = actor.id) for update;

    if not found then
        raise exception 'BOOKING_NOT_FOUND';
    end if;

    if (is_student and booking.status <> 'pending')
        or (not is_student and booking.status not in ('approved', 'ready')) then
        raise exception 'BOOKING_NOT_CANCELLABLE';
    end if;

    if booking.updated_at is distinct from p_expected_updated_at then
        raise exception 'BOOKING_CONFLICT';
    end if;

    reason := nullif(trim(p_reason), '');
    kind := case p_action when 'expire' then 'expired' else 'cancelled' end;

    if not is_student then
        if reason is null then
            raise exception 'BOOKING_REASON_REQUIRED';
        end if;

        if p_action = 'expire' and (now() at time zone 'Asia/Manila')::date <= booking.borrow_date then
            raise exception 'BOOKING_PICKUP_NOT_DUE';
        end if;

        operation := gen_random_uuid();
        movement_reason := case p_action when 'expire' then 'Unclaimed booking expired ' else 'Booking cancellation ' end
            || booking.request_no;

        -- Match review's item lock order to avoid deadlocks across bookings.
        perform i.id from public.items i
        join public.request_items ri on ri.item_id = i.id
        where ri.request_id = booking.id order by i.id for update of i;

        for line in select * from public.request_items
            where request_id = booking.id and qty_approved > 0 order by item_id
        loop
            select * into strict stock from public.items where id = line.item_id;

            if stock.reserved < line.qty_approved then
                raise exception 'BOOKING_STOCK_INCONSISTENT';
            end if;

            update public.items set available = available + line.qty_approved,
                reserved = reserved - line.qty_approved where id = stock.id returning * into stock;

            insert into public.stock_movements (
                item_id, item_code, request_id, actor_id, actor_name, type,
                delta, after_stock, reason, operation_id
            ) values (
                stock.id, stock.code, booking.id, actor.id, actor.first_name || ' ' || actor.last_name, 'release',
                jsonb_build_object('available', line.qty_approved, 'reserved', -line.qty_approved),
                jsonb_build_object('total', stock.total, 'available', stock.available, 'reserved', stock.reserved,
                    'checked_out', stock.checked_out, 'unusable', stock.unusable),
                movement_reason, operation
            );

            released := released + 1;
        end loop;
    end if;

    -- Unsent alerts would announce a review, approval or pickup that no longer applies.
    -- Messages already sending, accepted or uncertain are left as they are.
    update public.notification_deliveries d
    set status = 'cancelled', last_error_code = 'BOOKING_CANCELLED'
    from public.notification_events e
    where e.id = d.event_id and e.request_id = booking.id
        and d.status in ('queued', 'failed');

    update public.requests set status = 'cancelled', cancellation_kind = kind,
        cancellation_reason = reason, cancelled_by = actor.id, cancelled_at = now()
    where id = booking.id returning updated_at into saved_version;

    return jsonb_build_object('id', booking.id, 'reference', booking.request_no, 'status', 'cancelled',
        'kind', kind, 'updatedAt', saved_version, 'released', released);
end;
$$;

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
        -- A send that failed while its booking was being cancelled must not be retried.
        and r.status <> 'cancelled'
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

commit;
