-- Disposable users/items and schema assertions are rolled back together.
begin;

do $$
declare
    staff_id uuid := gen_random_uuid();
    student_id uuid := gen_random_uuid();
    category_id text := 'audit-' || gen_random_uuid();
    target_id uuid;
    second_item_id uuid;
    operation_id uuid;
    saved_version timestamptz;
    receipt jsonb;
    replay jsonb;
    prior public.items%rowtype;
    current_item public.items%rowtype;
    rejected boolean;
    visible_count integer;
begin
    insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
    select identity_id,'audit-' || identity_id || '@up.edu.ph',now(),
        jsonb_build_object('id_number',identity_id::text,'first_name','Audit','last_name','Tester')
    from unnest(array[staff_id,student_id]) identity_id;

    update public.profiles set role='lab_aid' where id=staff_id;

    insert into public.categories(id,name,type) values(category_id,'Audit equipment','equipment');

    perform set_config('request.jwt.claim.sub',staff_id::text,true);

    -- A catalogue creation must have history even with no opening stock movement.
    set local role authenticated;
    receipt := public.create_inventory_item('AUDIT-' || upper(substr(staff_id::text,1,8)),
        'Audit beaker','','equipment',category_id,'pcs','reusable','Shelf A',0,200,'Opening catalogue');
    reset role;

    target_id := (receipt->>'id')::uuid;

    if (select count(*) from public.inventory_audit_events where item_id=target_id and action='created') <> 1
        or exists(select 1 from public.stock_movements where item_id=target_id) then
        raise exception 'Zero stock creation audit is missing or changes the ledger';
    end if;

    set local role authenticated;
    receipt := public.create_inventory_item('AUDIT-' || upper(substr(student_id::text,1,8)),
        'Stocked audit beaker','','equipment',category_id,'pcs','reusable','Shelf A',100,200,'Opening stock');
    reset role;
    second_item_id := (receipt->>'id')::uuid;

    if (select count(*) from public.inventory_audit_events where item_id=second_item_id) <> 1
        or (select count(*) from public.stock_movements where item_id=second_item_id) <> 1 then
        raise exception 'Nonzero creation duplicated its audit or lost its stock ledger';
    end if;

    select updated_at into saved_version from public.items where id=target_id;
    operation_id := gen_random_uuid();

    set local role authenticated;
    receipt := public.adjust_inventory_stock(target_id,'add',500,saved_version,'Opening count',operation_id);
    replay := public.adjust_inventory_stock(target_id,'add',500,saved_version,'Opening count',operation_id);
    reset role;

    if replay->>'replayed' <> 'true' or (select count(*) from public.inventory_audit_events
        where item_id=target_id and action='stock_added') <> 1 then
        raise exception 'Stock retry duplicated its audit';
    end if;

    if not exists(select 1 from public.inventory_audit_events where item_id=target_id and action='stock_added'
        and before_state->>'available'='0' and after_state->>'available'='500') then
        raise exception 'Audit stock snapshots are incorrect';
    end if;

    select updated_at into saved_version from public.items where id=target_id;
    operation_id := gen_random_uuid();

    set local role authenticated;
    receipt := public.update_inventory_item_details(target_id,saved_version,'Renamed audit beaker',null,
        'Shelf B',null,null,'Correct location',operation_id);
    reset role;

    if not exists(select 1 from public.inventory_audit_events where item_id=target_id and action='details_edited'
        and before_state->>'location'='Shelf A' and after_state->>'location'='Shelf B') then
        raise exception 'Metadata changes did not produce a before/after audit';
    end if;

    select updated_at into saved_version from public.items where id=target_id;
    operation_id := gen_random_uuid();

    set local role authenticated;
    receipt := public.set_inventory_rationing(target_id,operation_id,saved_version,true,200,'Two per request','Stock policy');
    replay := public.set_inventory_rationing(target_id,operation_id,saved_version,true,200,'Two per request','Stock policy');
    reset role;

    if replay->>'replayed' <> 'true' or (select count(*) from public.inventory_audit_events
        where item_id=target_id and action='rationing_changed') <> 1 then
        raise exception 'Rationing audit missing or duplicated';
    end if;

    -- Retirement/reactivation cannot alter existing stock buckets, policies or metadata.
    update public.items set available=300,checked_out=200 where id=target_id;
    select * into prior from public.items where id=target_id;
    operation_id := gen_random_uuid();

    set local role authenticated;
    receipt := public.set_inventory_active(target_id,operation_id,prior.updated_at,false,'Temporarily retired');
    replay := public.set_inventory_active(target_id,operation_id,prior.updated_at,false,'Temporarily retired');
    reset role;

    if replay is distinct from receipt || jsonb_build_object('replayed',true)
        or not exists(select 1 from public.inventory_audit_events where id=(receipt->>'auditId')::uuid
            and item_id=target_id and action='retired') then
        raise exception 'Retirement receipt does not identify exactly one saved audit';
    end if;

    rejected := false;
    set local role authenticated;
    begin
        perform public.set_inventory_active(target_id,operation_id,prior.updated_at,true,'Different intent');
    exception when others then
        if sqlerrm <> 'LIFECYCLE_OPERATION_CONFLICT' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Retirement operation key accepted changed intent'; end if;

    rejected := false;
    set local role authenticated;
    begin
        perform public.set_inventory_active(target_id,gen_random_uuid(),prior.updated_at,true,'Stale version');
    exception when others then
        if sqlerrm <> 'LIFECYCLE_STALE' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Stale reactivation succeeded'; end if;

    select updated_at into saved_version from public.items where id=target_id;
    set local role authenticated;
    receipt := public.set_inventory_active(target_id,gen_random_uuid(),saved_version,true,'Back in service');
    reset role;

    select * into current_item from public.items where id=target_id;

    if not current_item.is_active or (current_item.total,current_item.available,current_item.reserved,current_item.checked_out,current_item.unusable,
        current_item.name,current_item.is_rationed,current_item.ration_limit)
        is distinct from (prior.total,prior.available,prior.reserved,prior.checked_out,prior.unusable,
        prior.name,prior.is_rationed,prior.ration_limit) then
        raise exception 'Catalogue state changed inventory balances or other fields';
    end if;

    -- Force the audit insert to fail: the enclosing metadata write must roll back too.
    alter table public.inventory_audit_events add constraint audit_test_failure check(action <> 'details_edited') not valid;
    rejected := false;
    set local role authenticated;
    begin
        perform public.update_inventory_item_details(target_id,current_item.updated_at,'Must roll back',null,null,null,null,null,gen_random_uuid());
    exception when check_violation then
        rejected := true;
    end;
    reset role;
    alter table public.inventory_audit_events drop constraint audit_test_failure;

    if not rejected or (select name from public.items where id=target_id) <> current_item.name
        or (select updated_at from public.items where id=target_id) <> current_item.updated_at then
        raise exception 'Inventory changed despite a failed audit insert';
    end if;

    -- Ordinary staff can read but cannot create, edit or delete audit evidence directly.
    set local role authenticated;
    select count(*) into visible_count from public.inventory_audit_events where item_id=target_id;
    reset role;
    if visible_count <> 6 then raise exception 'Staff audit history is incomplete: %',visible_count; end if;

    rejected := false;
    set local role authenticated;
    begin
        delete from public.inventory_audit_events where item_id=target_id;
    exception when insufficient_privilege then rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Staff deleted audit history'; end if;

    if has_table_privilege('authenticated','public.inventory_audit_events','insert')
        or has_function_privilege('authenticated',
            'les_private.append_inventory_audit(uuid,uuid,text,text,uuid,text,uuid,jsonb,jsonb,jsonb,text,timestamptz)','execute')
        or has_function_privilege('anon','public.set_inventory_active(uuid,uuid,timestamptz,boolean,text)','execute') then
        raise exception 'Audit forgery or anonymous mutation grants exist';
    end if;

    rejected := false;
    begin
        update public.inventory_audit_events set reason='Overwrite' where item_id=target_id;
    exception when others then rejected := true;
    end;
    if not rejected then raise exception 'Audit immutability trigger is missing'; end if;

    -- Saved actor names remain snapshots after a profile rename.
    update public.profiles set first_name='Renamed' where id=staff_id;
    if exists(select 1 from public.inventory_audit_events where item_id=target_id and actor_name <> 'Audit Tester') then
        raise exception 'Audit actor snapshot changed';
    end if;

    perform set_config('request.jwt.claim.sub',student_id::text,true);
    set local role authenticated;
    select count(*) into visible_count from public.inventory_audit_events where item_id=target_id;
    begin
        perform public.set_inventory_active(target_id,gen_random_uuid(),current_item.updated_at,false,'Student request');
        raise exception 'Student changed catalogue state';
    exception when others then
        if sqlerrm <> 'LIFECYCLE_FORBIDDEN' then raise; end if;
    end;
    reset role;
    if visible_count <> 0 then raise exception 'Student read staff audit history'; end if;

    perform set_config('request.jwt.claim.sub',staff_id::text,true);
    update auth.users set email_confirmed_at=null where id=staff_id;
    set local role authenticated;
    select count(*) into visible_count from public.inventory_audit_events where item_id=target_id;
    reset role;
    if visible_count <> 0 then raise exception 'Unverified staff read audit history'; end if;
end;
$$;

rollback;
