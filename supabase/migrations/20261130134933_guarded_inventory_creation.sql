-- Create catalogue entries and their initial stock ledger entry atomically.
begin;

create or replace function les_private.create_inventory_item(
    p_code text, p_name text, p_specification text, p_type text, p_category_id text,
    p_unit text, p_return_policy text, p_location text, p_initial_stock bigint,
    p_low_stock_threshold bigint, p_reason text default 'Initial inventory entry'
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    item public.items%rowtype;
    stock_reason text := coalesce(nullif(trim(p_reason), ''), 'Initial inventory entry');
begin
    if auth.uid() is null or coalesce(les_private.current_app_role(), '') not in ('admin', 'lab_aid') then
        raise exception 'ITEM_CREATE_FORBIDDEN';
    end if;

    select p.* into actor from public.profiles p join auth.users u on u.id = p.id
    where p.id = auth.uid() and p.is_active and p.role in ('admin', 'lab_aid')
        and u.email_confirmed_at is not null and not coalesce(u.is_anonymous, false)
        and (u.banned_until is null or u.banned_until <= now()) for share of p;

    if not found then raise exception 'ITEM_CREATE_FORBIDDEN'; end if;

    if coalesce(upper(trim(p_code)), '') !~ '^[A-Z0-9][A-Z0-9-]{0,49}$'
        or length(trim(coalesce(p_name, ''))) not between 1 and 200
        or length(coalesce(p_specification, '')) > 1000
        or length(coalesce(p_location, '')) > 200 or length(stock_reason) > 2000
        or p_type is null or p_type not in ('equipment', 'chemical', 'disposable')
        or p_unit is null or p_unit not in ('pcs', 'mL', 'L', 'mg', 'g', 'kg')
        or (p_type <> 'chemical' and p_unit <> 'pcs')
        or p_return_policy is null or p_return_policy not in ('reusable', 'consumable_reconcile', 'no_return')
        or p_initial_stock is null or p_initial_stock not between 0 and 9007199254740991
        or p_low_stock_threshold is null or p_low_stock_threshold not between 0 and 9007199254740991
        or (p_unit = 'pcs' and (p_initial_stock % 100 <> 0 or p_low_stock_threshold % 100 <> 0)) then
        raise exception 'ITEM_CREATE_INVALID';
    end if;

    perform 1 from public.categories
    where id = p_category_id and type = p_type and is_active for share;

    if not found then raise exception 'INVALID_CATEGORY_TYPE'; end if;

    insert into public.items(code, name, specification, type, category_id, unit,
        return_policy, location, total, available, low_stock_threshold)
    values(upper(trim(p_code)), trim(p_name), trim(coalesce(p_specification, '')), p_type,
        p_category_id, p_unit, p_return_policy, trim(coalesce(p_location, '')),
        p_initial_stock, p_initial_stock, p_low_stock_threshold)
    returning * into item;

    if p_initial_stock > 0 then
        insert into public.stock_movements(item_id, item_code, actor_id, actor_name,
            type, delta, after_stock, reason, operation_id)
        values(item.id, item.code, actor.id, trim(actor.first_name || ' ' || actor.last_name),
            'restock', jsonb_build_object('available', p_initial_stock, 'total', p_initial_stock),
            jsonb_build_object('total', item.total, 'available', item.available,
                'reserved', 0, 'checked_out', 0, 'unusable', 0), stock_reason, gen_random_uuid());
    end if;

    return jsonb_build_object('id', item.id, 'code', item.code, 'name', item.name);
end;
$$;

revoke all on function les_private.create_inventory_item(text,text,text,text,text,text,text,text,bigint,bigint,text)
    from public, anon, authenticated, service_role;

grant execute on function les_private.create_inventory_item(text,text,text,text,text,text,text,text,bigint,bigint,text)
    to authenticated;

-- Replace the previously hosted public definer with a user-scoped wrapper.
create or replace function public.create_inventory_item(
    p_code text, p_name text, p_specification text, p_type text, p_category_id text,
    p_unit text, p_return_policy text, p_location text, p_initial_stock bigint,
    p_low_stock_threshold bigint, p_reason text default 'Initial inventory entry'
) returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.create_inventory_item(p_code, p_name, p_specification, p_type,
        p_category_id, p_unit, p_return_policy, p_location, p_initial_stock, p_low_stock_threshold, p_reason);
$$;

revoke all on function public.create_inventory_item(text,text,text,text,text,text,text,text,bigint,bigint,text)
    from public, anon, authenticated, service_role;

grant execute on function public.create_inventory_item(text,text,text,text,text,text,text,text,bigint,bigint,text)
    to authenticated;

commit;
