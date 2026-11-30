-- Temporary fixtures only; no production stock is changed after rollback.
begin;

do $$
<<inventory_adjustments>>
declare
    staff_id uuid := gen_random_uuid();
    student_id uuid := gen_random_uuid();
    item_id uuid := gen_random_uuid();
    category_id text := 'stock-test-' || gen_random_uuid();
    operation_id uuid := gen_random_uuid();
    original_version timestamptz;
    saved_version timestamptz;
    result jsonb;
    rejected boolean;
begin
    insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
    select identity_id, 'stock-test-' || identity_id || '@up.edu.ph', now(),
        jsonb_build_object('id_number',identity_id::text,'first_name','Stock','last_name','Test')
    from unnest(array[staff_id,student_id]) identity_id;

    update public.profiles set role='admin' where id=staff_id;

    insert into public.categories(id,name,type) values(category_id,'Stock test','equipment');

    insert into public.items(id,code,name,type,category_id,unit,return_policy,total,available,reserved,checked_out,unusable)
    values(item_id,'TEST-' || upper(item_id::text),'Stock test beaker','equipment',category_id,'pcs','reusable',1000,500,200,200,100)
    returning updated_at into original_version;

    perform set_config('request.jwt.claim.sub',staff_id::text,true);
    set local role authenticated;
    result := public.adjust_inventory_stock(item_id,'add',200,original_version,'Test restock',operation_id);
    reset role;

    if result->>'replayed' <> 'false' or (result #>> '{stock,available}')::bigint <> 700
        or (result #>> '{stock,total}')::bigint <> 1200 then raise exception 'Incorrect stock adjustment'; end if;

    saved_version := (result->>'updatedAt')::timestamptz;

    if saved_version <= original_version then raise exception 'Item version did not advance'; end if;

    -- A response-lost retry uses its old version and still resolves to the original save.
    set local role authenticated;
    result := public.adjust_inventory_stock(item_id,'add',200,original_version,'Test restock',operation_id);
    reset role;
    if result->>'replayed' <> 'true' or (select available from public.items where id=item_id) <> 700
        or (select count(*) from public.stock_movements m where m.item_id=inventory_adjustments.item_id) <> 1 then
        raise exception 'Replay adjusted stock twice';
    end if;

    rejected := false;
    set local role authenticated;
    begin
        perform public.adjust_inventory_stock(item_id,'add',100,saved_version,'Different change',operation_id);
    exception when others then
        if sqlerrm <> 'OPERATION_ID_REUSED' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Operation key accepted different intent'; end if;

    rejected := false;
    set local role authenticated;
    begin
        perform public.adjust_inventory_stock(item_id,'add',100,original_version,'Stale change',gen_random_uuid());
    exception when others then
        if sqlerrm not like 'STOCK_CONFLICT:%' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Stale version accepted'; end if;

    rejected := false;
    set local role authenticated;
    begin
        perform public.adjust_inventory_stock(item_id,'remove',800,saved_version,'Excess removal',gen_random_uuid());
    exception when others then
        if sqlerrm <> 'EXCESSIVE_REMOVAL' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Reserved stock was removable'; end if;

    rejected := false;
    set local role authenticated;
    begin
        perform public.adjust_inventory_stock(item_id,'add',1,saved_version,'Fractional piece',gen_random_uuid());
    exception when others then
        if sqlerrm <> 'WHOLE_PIECES_ONLY' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Fractional equipment accepted'; end if;

    perform set_config('request.jwt.claim.sub',student_id::text,true);
    rejected := false;
    set local role authenticated;
    begin
        perform public.adjust_inventory_stock(item_id,'add',100,saved_version,'Student bypass',gen_random_uuid());
    exception when others then
        if sqlerrm <> 'STOCK_FORBIDDEN' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Student adjusted stock directly'; end if;

    perform set_config('request.jwt.claim.sub',staff_id::text,true);
    set local role authenticated;
    result := public.adjust_inventory_stock(item_id,'remove',700,saved_version,'Remove available only',gen_random_uuid());
    reset role;
    if (result #>> '{stock,available}')::bigint <> 0 or (result #>> '{stock,total}')::bigint <> 500
        or (result->>'updatedAt')::timestamptz <= saved_version then raise exception 'Removal conservation/version failed'; end if;

    update auth.users set email_confirmed_at=null where id=staff_id;
    rejected := false;
    set local role authenticated;
    begin
        perform public.adjust_inventory_stock(item_id,'add',100,(result->>'updatedAt')::timestamptz,'Unverified staff',gen_random_uuid());
    exception when others then
        if sqlerrm <> 'STOCK_FORBIDDEN' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Unverified staff adjusted stock'; end if;
end;
$$;

rollback;

select 'Stock adjustment authorization, replay, versions and balances passed; fixtures rolled back.' as result;
