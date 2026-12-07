-- Temporary fixtures only; no production data is changed after rollback.
begin;

do $$
declare
    staff_id uuid := gen_random_uuid();
    student_id uuid := gen_random_uuid();
    target_id uuid := gen_random_uuid();
    category_id text := 'edit-test-' || gen_random_uuid();
    operation_id uuid := gen_random_uuid();
    original_version timestamptz;
    saved_version timestamptz;
    snapshot_request_id uuid;
    before_row public.items%rowtype;
    after_row public.items%rowtype;
    result jsonb;
    rejected boolean;
begin
    insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
    select identity_id, 'edit-test-' || identity_id || '@up.edu.ph', now(),
        jsonb_build_object('id_number',identity_id::text,'first_name','Edit','last_name','Test')
    from unnest(array[staff_id,student_id]) identity_id;

    update public.profiles set role='admin' where id=staff_id;

    insert into public.categories(id,name,type) values(category_id,'Edit test','equipment');

    insert into public.items(id,code,name,type,category_id,unit,return_policy,total,available,reserved,checked_out,unusable,low_stock_threshold,tags)
    values(target_id,'EDIT-' || upper(target_id::text),'Edit test beaker','equipment',category_id,'pcs','reusable',1000,500,200,200,100,200,array['original-tag'])
    returning updated_at into original_version;

    insert into public.requests(requester_id,requester_snapshot,subject,purpose,borrow_date,return_date,submission_key)
    values(student_id,jsonb_build_object('id_number',student_id::text,'name','Edit Test',
        'email','edit-test@up.edu.ph','requester_type','undergraduate'),
        'Snapshot test','Editing item details','2026-12-01','2026-12-02',gen_random_uuid())
    returning id into snapshot_request_id;

    insert into public.request_items(request_id,item_id,item_code,item_name,item_type,unit,return_policy,
        qty_requested,qty_approved)
    values(snapshot_request_id,target_id,'EDIT-' || upper(target_id::text),'Edit test beaker','equipment','pcs',
        'reusable',100,100);

    select * into before_row from public.items where id=target_id;

    perform set_config('request.jwt.claim.sub',staff_id::text,true);
    set local role authenticated;
    result := public.update_inventory_item_details(target_id,original_version,'  Renamed beaker ','Borosilicate',
        'Cabinet A-3',300,array['glassware','borosilicate'],'Label correction',operation_id);
    reset role;

    select * into after_row from public.items where id=target_id;
    saved_version := (result->>'updatedAt')::timestamptz;

    -- A missing JSON key is NULL: ordinary <> would silently skip this assertion.
    if result->>'operationId' is distinct from operation_id::text or result->>'replayed' is distinct from 'false' or after_row.name <> 'Renamed beaker' or after_row.location <> 'Cabinet A-3'
        or after_row.specification <> 'Borosilicate' or after_row.low_stock_threshold <> 300
        or after_row.tags <> array['glassware','borosilicate'] then
        raise exception 'Details were not saved correctly';
    end if;

    if saved_version <= original_version or after_row.updated_at <> saved_version then
        raise exception 'Item version did not advance';
    end if;

    if (after_row.total,after_row.available,after_row.reserved,after_row.checked_out,after_row.unusable)
        is distinct from (before_row.total,before_row.available,before_row.reserved,before_row.checked_out,before_row.unusable)
        or after_row.unit <> before_row.unit or after_row.return_policy <> before_row.return_policy
        or after_row.type <> before_row.type or after_row.code <> before_row.code then
        raise exception 'Metadata edit changed stock or identity fields';
    end if;

    if (select item_name from public.request_items where request_items.request_id=snapshot_request_id and item_id=target_id)
        <> 'Edit test beaker' then
        raise exception 'Historical booking item snapshot changed';
    end if;

    if (select count(*) from public.inventory_item_edits e where e.item_id=target_id) <> 1
        or (select count(*) from public.stock_movements m where m.item_id=target_id) <> 0
        or (select e.changes #>> '{name,from}' from public.inventory_item_edits e where e.item_id=target_id) <> 'Edit test beaker' then
        raise exception 'Audit entry missing or stock ledger touched';
    end if;

    -- A response-lost retry uses the old version and still resolves to the original save.
    set local role authenticated;
    result := public.update_inventory_item_details(target_id,original_version,'  Renamed beaker ','Borosilicate',
        'Cabinet A-3',300,array['glassware','borosilicate'],'Label correction',operation_id);
    reset role;

    if result->>'operationId' is distinct from operation_id::text
        or (result->>'updatedAt')::timestamptz is distinct from saved_version
        or result->>'replayed' is distinct from 'true' or (select count(*) from public.inventory_item_edits e where e.item_id=target_id) <> 1 then
        raise exception 'Replay edited twice';
    end if;

    rejected := false;
    set local role authenticated;
    begin
        perform public.update_inventory_item_details(target_id,saved_version,'Different name',null,null,null,null,null,operation_id);
    exception when others then
        if sqlerrm <> 'OPERATION_ID_REUSED' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Operation key accepted different intent'; end if;

    -- The same fields with a different expected version are a different intent too.
    rejected := false;
    set local role authenticated;
    begin
        perform public.update_inventory_item_details(target_id,saved_version,'  Renamed beaker ','Borosilicate',
            'Cabinet A-3',300,array['glassware','borosilicate'],'Label correction',operation_id);
    exception when others then
        if sqlerrm <> 'OPERATION_ID_REUSED' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Operation key accepted a different version'; end if;

    -- Audit history also resists privileged maintenance overwrites.
    rejected := false;
    begin
        update public.inventory_item_edits set reason='tampered' where item_id=target_id;
    exception when others then
        if sqlerrm <> 'ITEM_EDIT_AUDIT_IMMUTABLE' then raise; end if;
        rejected := true;
    end;
    if not rejected then raise exception 'Privileged audit rewrite succeeded'; end if;

    rejected := false;
    set local role authenticated;
    begin
        perform public.update_inventory_item_details(target_id,original_version,'Stale name',null,null,null,null,null,gen_random_uuid());
    exception when others then
        if sqlerrm not like 'ITEM_EDIT_CONFLICT:%' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Stale version accepted'; end if;

    rejected := false;
    set local role authenticated;
    begin
        perform public.update_inventory_item_details(target_id,saved_version,'Renamed beaker',null,null,null,null,null,gen_random_uuid());
    exception when others then
        if sqlerrm <> 'ITEM_EDIT_NO_CHANGES' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Unchanged edit accepted'; end if;

    rejected := false;
    set local role authenticated;
    begin
        perform public.update_inventory_item_details(target_id,saved_version,null,null,null,150,null,null,gen_random_uuid());
    exception when others then
        if sqlerrm <> 'WHOLE_PIECES_ONLY' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Fractional piece threshold accepted'; end if;

    rejected := false;
    set local role authenticated;
    begin
        perform public.update_inventory_item_details(target_id,saved_version,'   ',null,null,null,null,null,gen_random_uuid());
    exception when others then
        if sqlerrm <> 'ITEM_EDIT_INVALID' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Blank name accepted'; end if;

    rejected := false;
    set local role authenticated;
    begin
        update public.inventory_item_edits set reason = 'tampered';
    exception when insufficient_privilege then
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Audit history was directly editable'; end if;

    perform set_config('request.jwt.claim.sub',student_id::text,true);
    rejected := false;
    set local role authenticated;
    begin
        perform public.update_inventory_item_details(target_id,saved_version,'Student edit',null,null,null,null,null,gen_random_uuid());
    exception when others then
        if sqlerrm <> 'ITEM_EDIT_FORBIDDEN' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Student edited item details'; end if;

    perform set_config('request.jwt.claim.sub',staff_id::text,true);
    update auth.users set email_confirmed_at=null where id=staff_id;
    rejected := false;
    set local role authenticated;
    begin
        perform public.update_inventory_item_details(target_id,saved_version,'Unverified edit',null,null,null,null,null,gen_random_uuid());
    exception when others then
        if sqlerrm <> 'ITEM_EDIT_FORBIDDEN' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Unverified staff edited item details'; end if;
end;
$$;

rollback;

select 'Item detail edit authorization, replay, versions, audit and stock isolation passed; fixtures rolled back.' as result;
