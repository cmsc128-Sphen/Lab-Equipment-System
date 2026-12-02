begin;

alter table public.requests
    add column cancellation_kind text check (cancellation_kind in ('cancelled', 'expired')),
    add column cancellation_reason text check (length(trim(cancellation_reason)) between 1 and 2000),
    add column cancelled_by uuid references public.profiles(id) on delete restrict,
    add column cancelled_at timestamptz,
    add constraint requests_cancellation_details_check check (
        (cancellation_kind is null) = (cancelled_by is null)
        and (cancelled_by is null) = (cancelled_at is null)
        and (cancellation_kind is null or status = 'cancelled')
        and (cancellation_kind is distinct from 'expired' or cancellation_reason is not null)
    );

create function les_private.cancel_booking(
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

    update public.requests set status = 'cancelled', cancellation_kind = kind,
        cancellation_reason = reason, cancelled_by = actor.id, cancelled_at = now()
    where id = booking.id returning updated_at into saved_version;

    return jsonb_build_object('id', booking.id, 'reference', booking.request_no, 'status', 'cancelled',
        'kind', kind, 'updatedAt', saved_version, 'released', released);
end;
$$;

revoke all on function les_private.cancel_booking(uuid, timestamptz, text, text) from public, anon, authenticated;
grant execute on function les_private.cancel_booking(uuid, timestamptz, text, text) to authenticated;

create function public.cancel_booking(
    p_request_id uuid, p_expected_updated_at timestamptz, p_action text, p_reason text
) returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.cancel_booking(p_request_id, p_expected_updated_at, p_action, p_reason);
$$;

revoke all on function public.cancel_booking(uuid, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.cancel_booking(uuid, timestamptz, text, text) to authenticated;

commit;
