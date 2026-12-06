-- Apply the same rationing rules to upgraded and fresh installations.
-- Historical schema/migration files retain their original definitions.
begin;

alter table public.items add column if not exists ration_policy_version bigint not null default 0;

alter table public.items drop constraint if exists item_ration_policy_check;

alter table public.items add constraint item_ration_policy_check check (
    length(ration_note) <= 1000 and
    ((not is_rationed and ration_limit is null and ration_note = '') or
        (is_rationed and length(trim(ration_note)) > 0 and
            (ration_limit is null or (ration_limit between 1 and 9007199254740991
                and (unit <> 'pcs' or ration_limit % 100 = 0)))))
);

-- Canonical columns are is_rationed/ration_note. API aliases need no parallel
-- database columns or synchronizing trigger. Preserve any legacy column data.
drop trigger if exists items_sync_rationing_policy_columns on public.items;

create or replace function les_private.set_inventory_rationing(p_item_id uuid, p_operation_id uuid,
    p_expected_updated_at timestamptz, p_is_rationed boolean, p_ration_limit bigint, p_ration_note text, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    stock public.items%rowtype;
    intent jsonb;
    result jsonb;
    previous jsonb;
    policy jsonb;
begin
    actor := les_private.lifecycle_actor();
    perform les_private.operation_input(p_operation_id, p_expected_updated_at, p_reason);
    if p_is_rationed is null or p_ration_note is null or length(p_ration_note) > 1000 or length(trim(p_reason)) = 0
        or (not p_is_rationed and (p_ration_limit is not null or trim(p_ration_note) <> ''))
        or (p_is_rationed and length(trim(p_ration_note)) = 0) then raise exception 'LIFECYCLE_INVALID'; end if;

    intent := jsonb_build_object('itemId', p_item_id, 'expectedUpdatedAt', p_expected_updated_at,
        'isRationed', p_is_rationed, 'rationLimit', p_ration_limit, 'rationNote', trim(p_ration_note), 'reason', trim(p_reason));
    result := les_private.operation_receipt('set_rationing', p_operation_id, intent);
    if result is not null then return result; end if;

    select * into stock from public.items where id = p_item_id for update;
    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;
    if stock.updated_at is distinct from p_expected_updated_at then raise exception 'LIFECYCLE_STALE'; end if;
    if p_ration_limit is not null then
        perform les_private.operation_quantity(jsonb_build_object('quantity', p_ration_limit), 'quantity', stock.unit, false);
    end if;

    previous := jsonb_build_object('isRationed', stock.is_rationed, 'rationLimit', stock.ration_limit, 'rationNote', stock.ration_note);
    policy := jsonb_build_object('isRationed', p_is_rationed, 'rationLimit', p_ration_limit, 'rationNote', trim(p_ration_note));
    if previous = policy then raise exception 'LIFECYCLE_STATE'; end if;

    update public.items set is_rationed = p_is_rationed, ration_limit = p_ration_limit,
        ration_note = trim(p_ration_note),
        ration_policy_version = ration_policy_version + 1
    where id = stock.id returning * into stock;
    insert into public.inventory_policy_changes(item_id, actor_id, operation_id, before_policy, after_policy, reason)
    values(stock.id, actor.id, p_operation_id, previous, policy, trim(p_reason));

    result := jsonb_build_object('itemId', stock.id, 'operationId', p_operation_id, 'updatedAt', stock.updated_at,
        'replayed', false, 'policy', policy);
    insert into public.inventory_operations(actor_id, operation_id, kind, item_id, payload, result)
    values(actor.id, p_operation_id, 'set_rationing', stock.id, intent, result);
    return result;
end;
$$;

revoke all on function les_private.set_inventory_rationing(uuid,uuid,timestamptz,boolean,bigint,text,text)
    from public, anon, authenticated, service_role;
grant execute on function les_private.set_inventory_rationing(uuid,uuid,timestamptz,boolean,bigint,text,text) to authenticated;
commit;
