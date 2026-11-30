-- Repeatable staff-only stock adjustments; never reset shared inventory.
begin;

-- Item versions must change even for successive writes in the same transaction.
create or replace function les_private.inventory_updated_at() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
    new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');

    return new;
end;
$$;

revoke all on function les_private.inventory_updated_at() from public, anon, authenticated, service_role;

drop trigger if exists items_updated on public.items;

create trigger items_updated before update on public.items
for each row execute function les_private.inventory_updated_at();

create or replace function les_private.adjust_inventory_stock(
    p_item_id uuid, p_adjustment_type text, p_quantity bigint,
    p_expected_updated_at timestamptz, p_reason text, p_operation_id uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    item public.items%rowtype;
    previous public.stock_movements%rowtype;
    delta bigint;
    movement_type text;
    new_available bigint;
    new_total bigint;
    saved_version timestamptz;
    deltas jsonb;
    balances jsonb;
begin
    if auth.uid() is null or coalesce(les_private.current_app_role(), '') not in ('admin', 'lab_aid') then
        raise exception 'STOCK_FORBIDDEN';
    end if;

    select p.* into actor from public.profiles p join auth.users u on u.id = p.id
    where p.id = auth.uid() and p.is_active and p.role in ('admin', 'lab_aid')
        and u.email_confirmed_at is not null and not coalesce(u.is_anonymous, false)
        and (u.banned_until is null or u.banned_until <= now()) for share of p;

    if not found then raise exception 'STOCK_FORBIDDEN'; end if;

    if p_operation_id is null or p_expected_updated_at is null or p_quantity is null
        or p_quantity <= 0 or p_quantity > 9007199254740991
        or p_adjustment_type is null or p_adjustment_type not in ('add', 'remove')
        or length(trim(coalesce(p_reason, ''))) < 3 or length(p_reason) > 2000 then
        raise exception 'STOCK_INVALID';
    end if;

    select * into item from public.items where id = p_item_id for update;

    if not found then raise exception 'STOCK_NOT_FOUND'; end if;

    delta := case when p_adjustment_type = 'add' then p_quantity else -p_quantity end;
    movement_type := case when p_adjustment_type = 'add' then 'restock' else 'adjust' end;
    deltas := jsonb_build_object('available', delta, 'total', delta);

    select * into previous from public.stock_movements
    where actor_id = actor.id and operation_id = p_operation_id and item_id = item.id;

    if found then
        if previous.type is distinct from movement_type or previous.delta is distinct from deltas
            or previous.reason is distinct from trim(p_reason) then
            raise exception 'OPERATION_ID_REUSED';
        end if;

        return jsonb_build_object('itemId', item.id, 'stock', previous.after_stock,
            'updatedAt', previous.created_at, 'replayed', true);
    end if;

    if not item.is_active then raise exception 'STOCK_INACTIVE'; end if;

    if item.updated_at is distinct from p_expected_updated_at then
        raise exception 'STOCK_CONFLICT:%', jsonb_build_object(
            'available', item.available, 'reserved', item.reserved, 'checkedOut', item.checked_out,
            'unusable', item.unusable, 'total', item.total, 'updatedAt', item.updated_at)::text;
    end if;

    if item.unit = 'pcs' and p_quantity % 100 <> 0 then raise exception 'WHOLE_PIECES_ONLY'; end if;

    new_available := item.available + delta;
    new_total := item.total + delta;

    if new_available < 0 then raise exception 'EXCESSIVE_REMOVAL'; end if;

    if new_total > 9007199254740991 then raise exception 'STOCK_INVALID'; end if;

    update public.items set available = new_available, total = new_total
    where id = item.id returning updated_at into saved_version;

    balances := jsonb_build_object('available', new_available, 'reserved', item.reserved,
        'checked_out', item.checked_out, 'unusable', item.unusable, 'total', new_total);

    insert into public.stock_movements(item_id, item_code, actor_id, actor_name, type, delta,
        after_stock, reason, operation_id, created_at)
    values(item.id, item.code, actor.id, trim(actor.first_name || ' ' || actor.last_name),
        movement_type, deltas, balances, trim(p_reason), p_operation_id, saved_version);

    return jsonb_build_object('itemId', item.id, 'stock', balances, 'updatedAt', saved_version, 'replayed', false);
end;
$$;

revoke all on function les_private.adjust_inventory_stock(uuid,text,bigint,timestamptz,text,uuid)
    from public, anon, authenticated, service_role;

grant execute on function les_private.adjust_inventory_stock(uuid,text,bigint,timestamptz,text,uuid) to authenticated;

-- Missing keys are rejected instead of silently generating a new operation on retry.
create or replace function public.adjust_inventory_stock(
    p_item_id uuid, p_adjustment_type text, p_quantity bigint,
    p_expected_updated_at timestamptz, p_reason text, p_operation_id uuid default null
) returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.adjust_inventory_stock(p_item_id, p_adjustment_type, p_quantity,
        p_expected_updated_at, p_reason, p_operation_id);
$$;

revoke all on function public.adjust_inventory_stock(uuid,text,bigint,timestamptz,text,uuid)
    from public, anon, authenticated, service_role;

grant execute on function public.adjust_inventory_stock(uuid,text,bigint,timestamptz,text,uuid) to authenticated;

commit;
