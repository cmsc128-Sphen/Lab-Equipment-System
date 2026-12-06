-- Long policy notes and versioned, idempotent changes work after upgrading.
begin;
do $$
declare
    staff uuid := gen_random_uuid();
    item public.items%rowtype;
    operation uuid := gen_random_uuid();
    saved jsonb;
    replay jsonb;
begin
    insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
    values(staff,staff || '@up.edu.ph',now(),jsonb_build_object('id_number',staff::text,'first_name','Policy','last_name','Test'));
    update public.profiles set role='admin' where id=staff;
    insert into public.categories(id,name,type) values('upgrade-policy','Policy test','equipment');
    insert into public.items(code,name,type,category_id,unit,return_policy,total,available)
    values('UPGRADE-POLICY','Policy test','equipment','upgrade-policy','pcs','reusable',1000,1000) returning * into item;
    perform set_config('request.jwt.claim.sub',staff::text,true);
    set local role authenticated;
    saved := public.set_inventory_rationing(item.id,operation,item.updated_at,true,200,repeat('x',1000),'Set policy');
    replay := public.set_inventory_rationing(item.id,operation,item.updated_at,true,200,repeat('x',1000),'Set policy');
    reset role;
    if not (replay->>'replayed')::boolean or replay->>'operationId' <> saved->>'operationId' then
        raise exception 'Policy retry did not replay the original operation';
    end if;
    select * into item from public.items where id=item.id;
    if item.ration_policy_version <> 1 or length(item.ration_note) <> 1000 or item.available <> 1000 then
        raise exception 'Policy update changed stock, lost its note, or incremented its version twice';
    end if;
    begin
        set local role authenticated;
        perform public.set_inventory_rationing(item.id,gen_random_uuid(),item.updated_at,true,200,'','Empty note');
        raise exception 'Blank policy note was accepted';
    exception when raise_exception then
        if sqlerrm <> 'LIFECYCLE_INVALID' then raise; end if;
    end;
    reset role;
end;
$$;
rollback;
