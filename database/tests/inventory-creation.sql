-- All identities, items and ledger entries in this test are rolled back.
begin;

do $$
declare
    staff_id uuid := gen_random_uuid();
    student_id uuid := gen_random_uuid();
    category_id text := 'create-test-' || gen_random_uuid();
    item_code text := 'TEST-' || upper(gen_random_uuid()::text);
    result jsonb;
    created_id uuid;
    rejected boolean;
    scenario text;
begin
    insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
    select identity_id, 'create-test-' || identity_id || '@up.edu.ph', now(),
        jsonb_build_object('id_number',identity_id::text,'first_name','Creation','last_name','Test')
    from unnest(array[staff_id,student_id]) identity_id;

    update public.profiles set role='admin' where id=staff_id;

    insert into public.categories(id,name,type) values(category_id,'Creation test','equipment');

    -- An authorized call saves exact balances, threshold, policy and one ledger entry.
    perform set_config('request.jwt.claim.sub',staff_id::text,true);

    set local role authenticated;
    result := public.create_inventory_item(item_code,'Test beaker','','equipment',category_id,
        'pcs','reusable','Test cabinet',600,500,'Initial test stock');
    reset role;

    created_id := (result->>'id')::uuid;

    if not exists(select 1 from public.items where id=created_id and total=600 and available=600
        and reserved=0 and checked_out=0 and unusable=0 and low_stock_threshold=500 and return_policy='reusable')
        or (select count(*) from public.stock_movements where item_id=created_id) <> 1 then
        raise exception 'Creation balances or audit entry are incorrect';
    end if;

    -- Duplicate codes must never add stock or another audit entry.
    rejected := false;

    set local role authenticated;
    begin
        perform public.create_inventory_item(item_code,'Test beaker','','equipment',category_id,
            'pcs','reusable','',600,500,'Duplicate test');
    exception when unique_violation then
        rejected := true;
    end;
    reset role;

    if not rejected or (select count(*) from public.stock_movements where item_id=created_id) <> 1 then
        raise exception 'Duplicate creation changed stock';
    end if;

    -- Direct RPC access cannot bypass role, verification, ban, or active-profile checks.
    foreach scenario in array array['student','banned','unverified','inactive','anonymous'] loop
        update auth.users set banned_until=null,email_confirmed_at=now(),is_anonymous=false where id=staff_id;
        update public.profiles set is_active=true where id=staff_id;

        perform set_config('request.jwt.claim.sub',staff_id::text,true);

        case scenario
            when 'student' then perform set_config('request.jwt.claim.sub',student_id::text,true);
            when 'banned' then update auth.users set banned_until=now()+interval '1 day' where id=staff_id;
            when 'unverified' then update auth.users set email_confirmed_at=null where id=staff_id;
            when 'inactive' then update public.profiles set is_active=false where id=staff_id;
            when 'anonymous' then update auth.users set is_anonymous=true where id=staff_id;
        end case;

        rejected := false;

        set local role authenticated;
        begin
            perform public.create_inventory_item('DENIED-' || upper(scenario),'Denied item','','equipment',category_id,
                'pcs','reusable','',0,0,'Authorization test');
        exception when others then
            if sqlerrm <> 'ITEM_CREATE_FORBIDDEN' then raise; end if;
            rejected := true;
        end;
        reset role;

        if not rejected then raise exception 'Creation allowed for %',scenario; end if;
    end loop;

    update auth.users set banned_until=null,email_confirmed_at=now(),is_anonymous=false where id=staff_id;
    update public.profiles set is_active=true where id=staff_id;

    perform set_config('request.jwt.claim.sub',staff_id::text,true);

    -- Invalid threshold precision is rejected inside the database too.
    rejected := false;

    set local role authenticated;
    begin
        perform public.create_inventory_item('INVALID-THRESHOLD','Invalid item','','equipment',category_id,
            'pcs','reusable','',0,50,'Precision test');
    exception when others then
        if sqlerrm <> 'ITEM_CREATE_INVALID' then raise; end if;
        rejected := true;
    end;
    reset role;

    if not rejected then raise exception 'Fractional piece threshold allowed'; end if;

    update public.categories set is_active=false where id=category_id;

    rejected := false;

    set local role authenticated;
    begin
        perform public.create_inventory_item('INACTIVE-CATEGORY','Invalid item','','equipment',category_id,
            'pcs','reusable','',0,0,'Category test');
    exception when others then
        if sqlerrm <> 'INVALID_CATEGORY_TYPE' then raise; end if;
        rejected := true;
    end;
    reset role;

    if not rejected then raise exception 'Inactive category allowed'; end if;

    if has_function_privilege('anon','public.create_inventory_item(text,text,text,text,text,text,text,text,bigint,bigint,text)','execute') then
        raise exception 'Anonymous role can execute creation';
    end if;
end;
$$;

rollback;
