begin;

create or replace function les_private.checkout_booking(
    p_request_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz, p_items jsonb, p_notes text default ''
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    booking public.requests%rowtype;
    saved public.lifecycle_operations%rowtype;
    lines jsonb;
    intent jsonb;
    result jsonb;
    line record;
    stock public.items%rowtype;
    reusable boolean;
begin
    if auth.uid() is null or coalesce(les_private.current_app_role(), '') not in ('admin', 'lab_aid') then
        raise exception 'LIFECYCLE_FORBIDDEN';
    end if;

    select * into actor from public.profiles where id = auth.uid() and is_active for share;

    if not found or actor.role not in ('admin', 'lab_aid') then raise exception 'LIFECYCLE_FORBIDDEN'; end if;

    if p_operation_id is null or p_expected_updated_at is null or not isfinite(p_expected_updated_at)
        or p_notes is null or length(p_notes) > 2000 then raise exception 'LIFECYCLE_INVALID'; end if;

    lines := les_private.lifecycle_lines(p_items, true);
    intent := jsonb_build_object('requestId', p_request_id, 'expectedUpdatedAt', p_expected_updated_at, 'items', lines, 'notes', trim(p_notes));

    perform pg_advisory_xact_lock(hashtextextended('les_lifecycle:' || actor.id::text || ':' || p_operation_id::text, 0));

    select * into saved from public.lifecycle_operations where actor_id = actor.id and operation_id = p_operation_id;

    if found then
        if saved.kind <> 'pickup' or saved.payload is distinct from intent then raise exception 'LIFECYCLE_OPERATION_CONFLICT'; end if;
        return saved.result || jsonb_build_object('replayed', true);
    end if;

    select * into booking from public.requests where id = p_request_id for update;

    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;

    if booking.updated_at is distinct from p_expected_updated_at then raise exception 'LIFECYCLE_STALE'; end if;
    if booking.status <> 'ready' then raise exception 'LIFECYCLE_STATE'; end if;

    if jsonb_array_length(lines) <> (select count(*) from public.request_items where request_id = booking.id and qty_approved > 0)
        or exists (select 1 from jsonb_array_elements(lines) a where not exists (
            select 1 from public.request_items ri where ri.request_id = booking.id and ri.qty_approved > 0
                and ri.id = (a->>'requestItemId')::uuid))
        or not exists (select 1 from jsonb_array_elements(lines) a where (a->>'quantity')::bigint > 0) then
        raise exception 'LIFECYCLE_INVALID';
    end if;

    perform i.id from public.items i join public.request_items ri on ri.item_id = i.id
    where ri.request_id = booking.id and ri.qty_approved > 0 order by i.id for update of i;

    for line in select ri.*, (a->>'quantity')::bigint as issued
        from public.request_items ri join jsonb_array_elements(lines) a on ri.id = (a->>'requestItemId')::uuid
        where ri.request_id = booking.id order by ri.item_id
    loop
        select * into stock from public.items where id = line.item_id;

        if line.issued > line.qty_approved or stock.reserved < line.qty_approved
            or (line.unit = 'pcs' and line.issued % 100 <> 0) then raise exception 'LIFECYCLE_QUANTITY'; end if;

        reusable := line.item_type = 'equipment' and line.return_policy = 'reusable';

        update public.items set reserved = reserved - line.qty_approved,
            available = available + line.qty_approved - line.issued,
            checked_out = checked_out + case when reusable then line.issued else 0 end,
            total = total - case when reusable then 0 else line.issued end
        where id = stock.id returning * into stock;

        insert into public.request_fulfillments (request_item_id, request_id, unit, is_returnable,
            qty_allocated, qty_issued, issued_by, operation_id)
        values (line.id, booking.id, line.unit, reusable, line.qty_approved, line.issued, actor.id, p_operation_id);

        insert into public.stock_movements (item_id, item_code, request_id, actor_id, actor_name, type,
            delta, after_stock, reason, operation_id)
        values (stock.id, stock.code, booking.id, actor.id, actor.first_name || ' ' || actor.last_name,
            case when line.issued = 0 then 'release' when reusable then 'checkout' else 'consume' end,
            jsonb_build_object('reserved', -line.qty_approved, 'available', line.qty_approved - line.issued,
                'checked_out', case when reusable then line.issued else 0 end, 'total', case when reusable then 0 else -line.issued end),
            jsonb_build_object('total', stock.total, 'available', stock.available, 'reserved', stock.reserved,
                'checked_out', stock.checked_out, 'unusable', stock.unusable),
            coalesce(nullif(trim(p_notes), ''), 'Physical pickup; unissued allocations released'), p_operation_id);
    end loop;

    update public.requests set status = case
        when exists (
            select 1 from public.request_fulfillments f
            where f.request_id = booking.id and f.is_returnable
              and f.qty_issued > f.qty_returned_good + f.qty_returned_damaged + f.qty_loss_resolved
        ) then 'claimed'
        when exists (
            select 1 from public.request_items ri
            join public.request_fulfillments f on f.request_item_id = ri.id
            where ri.request_id = booking.id and ri.item_type = 'chemical' and f.qty_issued > 0
        ) then 'claimed'
        else 'closed'
    end
    where id = booking.id returning * into booking;

    result := jsonb_build_object('requestId', booking.id, 'reference', booking.request_no, 'status', booking.status,
        'operationId', p_operation_id, 'updatedAt', booking.updated_at, 'replayed', false);

    insert into public.lifecycle_operations (actor_id, operation_id, kind, request_id, payload, result)
    values (actor.id, p_operation_id, 'pickup', booking.id, intent, result);

    return result;
end;
$$;

revoke all on function les_private.checkout_booking(uuid, uuid, timestamptz, jsonb, text) from public, anon, authenticated, service_role;
grant execute on function les_private.checkout_booking(uuid, uuid, timestamptz, jsonb, text) to authenticated;

commit;
