-- Per-request rationing policy (S4-24).
begin;

alter table public.items
    add column if not exists rationed boolean not null default false,
    add column if not exists ration_limit bigint,
    add column if not exists ration_explanation text not null default '',
    add column if not exists ration_policy_version bigint not null default 0;

alter table public.request_items
    add column if not exists ration_policy_version bigint not null default 0;

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conrelid = 'public.items'::regclass and conname = 'items_ration_limit_check'
    ) then
        alter table public.items
            add constraint items_ration_limit_check
            check (ration_limit is null or ration_limit between 1 and 9007199254740991);
    end if;

    if not exists (
        select 1 from pg_constraint
        where conrelid = 'public.items'::regclass and conname = 'items_ration_explanation_check'
    ) then
        alter table public.items
            add constraint items_ration_explanation_check
            check (length(ration_explanation) <= 1000);
    end if;

    if not exists (
        select 1 from pg_constraint
        where conrelid = 'public.items'::regclass and conname = 'items_ration_consistency_check'
    ) then
        alter table public.items
            add constraint items_ration_consistency_check
            check (not rationed or ration_limit is null or ration_limit > 0);
    end if;
end;
$$;

create or replace function les_private.enforce_item_rationing() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
    policy public.items%rowtype;
    booking public.requests%rowtype;
begin
    select i.* into policy
    from public.items i
    where i.id = new.item_id
    for share;

    if not found then
        raise exception 'RATION_ITEM_NOT_FOUND';
    end if;

    select r.* into booking
    from public.requests r
    where r.id = new.request_id;

    if tg_op = 'INSERT' then
        new.ration_policy_version := policy.ration_policy_version;
    elsif tg_op = 'UPDATE' and booking.status = 'pending'
        and coalesce(old.ration_policy_version, 0) <> policy.ration_policy_version
        and new.qty_requested is distinct from old.qty_requested then
        new.ration_policy_version := policy.ration_policy_version;
    elsif tg_op = 'UPDATE' and booking.status = 'pending'
        and coalesce(old.ration_policy_version, 0) <> policy.ration_policy_version
        and new.qty_approved is distinct from old.qty_approved then
        raise exception 'RATION_POLICY_CHANGED';
    elsif tg_op = 'UPDATE' then
        new.ration_policy_version := policy.ration_policy_version;
    end if;

    if policy.rationed and policy.ration_limit is not null then
        if tg_op = 'INSERT' and new.qty_requested > policy.ration_limit then
            raise exception 'RATION_LIMIT_EXCEEDED';
        end if;

        if tg_op = 'UPDATE' and new.qty_requested > policy.ration_limit then
            raise exception 'RATION_LIMIT_EXCEEDED';
        end if;

        if tg_op = 'UPDATE' and new.qty_approved > policy.ration_limit then
            raise exception 'RATION_LIMIT_EXCEEDED';
        end if;

        if policy.unit = 'pcs' and (
            new.qty_requested % 100 <> 0
            or new.qty_approved % 100 <> 0
            or policy.ration_limit % 100 <> 0
        ) then
            raise exception 'RATION_LIMIT_INVALID';
        end if;
    end if;

    return new;
end;
$$;

revoke all on function les_private.enforce_item_rationing() from public, anon, authenticated, service_role;

drop trigger if exists request_items_enforce_rationing on public.request_items;

create trigger request_items_enforce_rationing
before insert or update of qty_requested, qty_approved on public.request_items
for each row execute function les_private.enforce_item_rationing();

-- Preserve the S4-22 overload for existing clients and tests.
drop function if exists les_private.update_inventory_item_details(
    uuid,timestamptz,text,text,text,bigint,text[],text,uuid
);

drop function if exists public.update_inventory_item_details(
    uuid,timestamptz,text,text,text,bigint,text[],text,uuid
);

-- Append ration fields to the S4-22 details audit operation.
create or replace function les_private.update_inventory_item_details(
    p_item_id uuid, p_expected_updated_at timestamptz, p_name text, p_specification text,
    p_location text, p_low_stock_threshold bigint, p_tags text[], p_reason text, p_operation_id uuid,
    p_rationed boolean default null, p_ration_limit bigint default null,
    p_ration_explanation text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    item public.items%rowtype;
    previous public.inventory_item_edits%rowtype;
    requested_fields jsonb;
    field_changes jsonb := '{}'::jsonb;
    clean_reason text := nullif(trim(coalesce(p_reason, '')), '');
    new_name text;
    new_specification text;
    new_location text;
    new_threshold bigint;
    new_tags text[];
    new_rationed boolean;
    new_ration_limit bigint;
    new_ration_explanation text;
    saved_version timestamptz;
    policy_changed boolean := false;
begin
    if auth.uid() is null or coalesce(les_private.current_app_role(), '') not in ('admin', 'lab_aid') then
        raise exception 'ITEM_EDIT_FORBIDDEN';
    end if;

    select p.* into actor from public.profiles p join auth.users u on u.id = p.id
    where p.id = auth.uid() and p.is_active and p.role in ('admin', 'lab_aid')
        and u.email_confirmed_at is not null and not coalesce(u.is_anonymous, false)
        and (u.banned_until is null or u.banned_until <= now()) for share of p;

    if not found then raise exception 'ITEM_EDIT_FORBIDDEN'; end if;

    if p_operation_id is null or p_expected_updated_at is null
        or (p_name is null and p_specification is null and p_location is null
            and p_low_stock_threshold is null and p_tags is null
            and p_rationed is null and p_ration_limit is null and p_ration_explanation is null)
        or (p_name is not null and length(trim(p_name)) not between 1 and 200)
        or length(trim(coalesce(p_specification, ''))) > 1000
        or length(trim(coalesce(p_location, ''))) > 200
        or (p_low_stock_threshold is not null and p_low_stock_threshold not between 0 and 9007199254740991)
        or (p_tags is not null and (
            cardinality(p_tags) > 20 or array_position(p_tags, null) is not null
            or exists (select 1 from unnest(p_tags) tag where length(trim(tag)) = 0)
        ))
        or (p_rationed is not null and p_rationed not in (true, false))
        or (p_ration_limit is not null and p_ration_limit not between 1 and 9007199254740991)
        or (p_ration_explanation is not null and length(trim(p_ration_explanation)) > 1000)
        or length(coalesce(p_reason, '')) > 2000 then
        raise exception 'ITEM_EDIT_INVALID';
    end if;

    select * into item from public.items where id = p_item_id for update;
    if not found then raise exception 'ITEM_EDIT_NOT_FOUND'; end if;

    requested_fields := jsonb_strip_nulls(jsonb_build_object(
        'name', trim(p_name), 'specification', trim(p_specification), 'location', trim(p_location),
        'lowStockThreshold', p_low_stock_threshold, 'tags', p_tags,
        'rationed', p_rationed, 'rationLimit', p_ration_limit,
        'rationExplanation', trim(p_ration_explanation)));

    select * into previous from public.inventory_item_edits
    where actor_id = actor.id and operation_id = p_operation_id;

    if found then
        if previous.item_id <> item.id or previous.requested is distinct from requested_fields
            or previous.reason is distinct from clean_reason then
            raise exception 'OPERATION_ID_REUSED';
        end if;

        return jsonb_build_object('itemId', item.id, 'updatedAt', previous.created_at,
            'replayed', true, 'changes', previous.changes);
    end if;

    if item.updated_at is distinct from p_expected_updated_at then
        raise exception 'ITEM_EDIT_CONFLICT:%', jsonb_build_object(
            'name', item.name, 'specification', item.specification, 'location', item.location,
            'lowStockThreshold', item.low_stock_threshold, 'tags', item.tags,
            'rationed', item.rationed, 'rationLimit', item.ration_limit,
            'rationExplanation', item.ration_explanation, 'updatedAt', item.updated_at)::text;
    end if;

    new_name := coalesce(trim(p_name), item.name);
    new_specification := coalesce(trim(p_specification), item.specification);
    new_location := coalesce(trim(p_location), item.location);
    new_threshold := coalesce(p_low_stock_threshold, item.low_stock_threshold);
    new_tags := coalesce(p_tags, item.tags);
    new_rationed := coalesce(p_rationed, item.rationed);
    new_ration_limit := coalesce(p_ration_limit, item.ration_limit);
    new_ration_explanation := coalesce(trim(p_ration_explanation), item.ration_explanation);

    if not new_rationed then
        new_ration_limit := null;
        new_ration_explanation := '';
    end if;

    if item.unit = 'pcs' and new_threshold % 100 <> 0 then raise exception 'WHOLE_PIECES_ONLY'; end if;
    if item.unit = 'pcs' and new_rationed and new_ration_limit is not null
        and new_ration_limit % 100 <> 0 then raise exception 'RATION_LIMIT_INVALID'; end if;

    if new_name is distinct from item.name then field_changes := field_changes || jsonb_build_object('name', jsonb_build_object('from', item.name, 'to', new_name)); end if;
    if new_specification is distinct from item.specification then field_changes := field_changes || jsonb_build_object('specification', jsonb_build_object('from', item.specification, 'to', new_specification)); end if;
    if new_location is distinct from item.location then field_changes := field_changes || jsonb_build_object('location', jsonb_build_object('from', item.location, 'to', new_location)); end if;
    if new_threshold is distinct from item.low_stock_threshold then field_changes := field_changes || jsonb_build_object('lowStockThreshold', jsonb_build_object('from', item.low_stock_threshold, 'to', new_threshold)); end if;
    if new_tags is distinct from item.tags then field_changes := field_changes || jsonb_build_object('tags', jsonb_build_object('from', item.tags, 'to', new_tags)); end if;
    if new_rationed is distinct from item.rationed then field_changes := field_changes || jsonb_build_object('rationed', jsonb_build_object('from', item.rationed, 'to', new_rationed)); end if;
    if new_ration_limit is distinct from item.ration_limit then field_changes := field_changes || jsonb_build_object('rationLimit', jsonb_build_object('from', item.ration_limit, 'to', new_ration_limit)); end if;
    if new_ration_explanation is distinct from item.ration_explanation then field_changes := field_changes || jsonb_build_object('rationExplanation', jsonb_build_object('from', item.ration_explanation, 'to', new_ration_explanation)); end if;
    policy_changed := new_rationed is distinct from item.rationed
        or new_ration_limit is distinct from item.ration_limit
        or new_ration_explanation is distinct from item.ration_explanation;

    if field_changes = '{}'::jsonb then raise exception 'ITEM_EDIT_NO_CHANGES'; end if;

    update public.items
    set name = new_name, specification = new_specification, location = new_location,
        low_stock_threshold = new_threshold, tags = new_tags,
        rationed = new_rationed, ration_limit = new_ration_limit,
        ration_explanation = new_ration_explanation,
        ration_policy_version = case when policy_changed
            then ration_policy_version + 1 else ration_policy_version end
    where id = item.id returning updated_at into saved_version;

    insert into public.inventory_item_edits(item_id, item_code, actor_id, actor_name,
        operation_id, requested, changes, reason, created_at)
    values(item.id, item.code, actor.id, trim(actor.first_name || ' ' || actor.last_name),
        p_operation_id, requested_fields, field_changes, clean_reason, saved_version);

    return jsonb_build_object('itemId', item.id, 'updatedAt', saved_version, 'replayed', false,
        'changes', field_changes);
end;
$$;

revoke all on function les_private.update_inventory_item_details(uuid,timestamptz,text,text,text,bigint,text[],text,uuid,boolean,bigint,text)
    from public, anon, authenticated, service_role;

grant execute on function les_private.update_inventory_item_details(uuid,timestamptz,text,text,text,bigint,text[],text,uuid,boolean,bigint,text)
    to authenticated;

create or replace function public.update_inventory_item_details(
    p_item_id uuid, p_expected_updated_at timestamptz, p_name text, p_specification text,
    p_location text, p_low_stock_threshold bigint, p_tags text[], p_reason text, p_operation_id uuid default null,
    p_rationed boolean default null, p_ration_limit bigint default null,
    p_ration_explanation text default null
) returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.update_inventory_item_details(p_item_id, p_expected_updated_at, p_name,
        p_specification, p_location, p_low_stock_threshold, p_tags, p_reason, p_operation_id,
        p_rationed, p_ration_limit, p_ration_explanation);
$$;

revoke all on function public.update_inventory_item_details(uuid,timestamptz,text,text,text,bigint,text[],text,uuid,boolean,bigint,text)
    from public, anon, authenticated, service_role;

grant execute on function public.update_inventory_item_details(uuid,timestamptz,text,text,text,bigint,text[],text,uuid,boolean,bigint,text)
    to authenticated;

commit;
