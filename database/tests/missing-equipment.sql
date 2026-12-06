-- This complete workflow uses disposable identities and stock, then rolls everything back.
begin;

do $$
declare
    student uuid := gen_random_uuid();
    staff uuid := gen_random_uuid();
    aide uuid := gen_random_uuid();
    outsider uuid := gen_random_uuid();
    equipment public.items%rowtype;
    booking public.requests%rowtype;
    line_id uuid;
    incident_id uuid;
    flag_operation uuid := gen_random_uuid();
    flag_version timestamptz;
    flag_payload jsonb;
    saved jsonb;
    history jsonb;
    rejected boolean;
begin
    insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
    select identity_id,identity_id || '@up.edu.ph',now(),
        jsonb_build_object('id_number',identity_id::text,'first_name','Missing','last_name','Fixture')
    from unnest(array[student,staff,aide,outsider]) identity_id;

    update public.profiles set role='admin' where id=staff;
    update public.profiles set role='lab_aid' where id=aide;

    insert into public.categories(id,name,type) values('missing-fixture','Missing fixture','equipment');
    insert into public.items(code,name,type,category_id,unit,return_policy,total,available)
    values('MISSING-FIXTURE','Missing fixture beaker','equipment','missing-fixture','pcs','reusable',1000,1000)
    returning * into equipment;

    perform set_config('request.jwt.claim.sub',student::text,true);
    set local role authenticated;
    saved := public.submit_booking(gen_random_uuid(),'Chem 16','Research',(now() at time zone 'Asia/Manila')::date,
        (now() at time zone 'Asia/Manila')::date,jsonb_build_array(jsonb_build_object('inventoryId',equipment.id,'quantity',600)));
    reset role;

    select * into booking from public.requests where id=(saved->>'id')::uuid;
    select id into line_id from public.request_items where request_id=booking.id;

    perform set_config('request.jwt.claim.sub',staff::text,true);
    set local role authenticated;
    perform public.review_booking(booking.id,booking.updated_at,'approved',jsonb_build_array(jsonb_build_object('id',line_id,'quantity',600)),'','');
    reset role;
    select * into booking from public.requests where id=booking.id;
    set local role authenticated;
    perform public.review_booking(booking.id,booking.updated_at,'ready','[]'::jsonb,'','');
    reset role;
    select * into booking from public.requests where id=booking.id;
    set local role authenticated;
    perform public.checkout_booking(booking.id,gen_random_uuid(),booking.updated_at,
        jsonb_build_array(jsonb_build_object('requestItemId',line_id,'quantity',600)),'');
    reset role;
    select * into booking from public.requests where id=booking.id;

    -- Aides can investigate without crediting available stock or settling the loan.
    perform set_config('request.jwt.claim.sub',aide::text,true);
    flag_version := booking.updated_at;
    flag_payload := jsonb_build_array(jsonb_build_object('requestItemId',line_id,'quantity',300,'notes','Three units not located'));
    set local role authenticated;
    saved := public.flag_missing_equipment(booking.id,flag_operation,flag_version,flag_payload,'');
    if public.flag_missing_equipment(booking.id,flag_operation,flag_version,flag_payload,'')->>'replayed' <> 'true' then
        raise exception 'Missing replay was not recognized';
    end if;
    reset role;
    incident_id := (saved->'incidents'->0->>'incidentId')::uuid;
    select * into booking from public.requests where id=booking.id;

    set local role authenticated;
    rejected := false;
    begin
        perform public.flag_missing_equipment(booking.id,gen_random_uuid(),booking.updated_at,
            jsonb_build_array(jsonb_build_object('requestItemId',line_id,'quantity',400,'notes','Overflag')),'');
    exception when others then
        if sqlerrm <> 'LIFECYCLE_QUANTITY' then raise; end if;
        rejected := true;
    end;
    if not rejected then raise exception 'Already flagged quantities could be flagged again'; end if;

    perform public.flag_missing_equipment(booking.id,gen_random_uuid(),booking.updated_at,
        jsonb_build_array(jsonb_build_object('requestItemId',line_id,'quantity',100,'notes','Another unit located off-site')),'');
    reset role;
    select * into booking from public.requests where id=booking.id;

    -- Both flags share transaction now(); make the intended earliest incident explicit.
    update public.missing_incidents set created_at = now() - interval '1 second' where id = incident_id;

    set local role authenticated;
    rejected := false;
    begin
        perform public.flag_missing_equipment(booking.id,gen_random_uuid(),flag_version,flag_payload,'');
    exception when others then
        if sqlerrm <> 'LIFECYCLE_STALE' then raise; end if;
        rejected := true;
    end;
    if not rejected then raise exception 'New missing operation accepted a stale booking version'; end if;

    history := public.get_booking_missing(booking.id,1,1);
    if history->>'total' <> '2' or jsonb_array_length(history->'incidents') <> 1
        or history->'balances'->0->>'unresolved' <> '400' or (history->>'updatedAt')::timestamptz <> booking.updated_at then
        raise exception 'Missing page lost its complete balances or exact version';
    end if;
    if jsonb_array_length(public.get_booking_missing(booking.id,2,1)->'incidents') <> 1 then
        raise exception 'Second missing history page unavailable';
    end if;

    rejected := false;
    begin
        perform public.resolve_missing_equipment_loss(booking.id,gen_random_uuid(),booking.updated_at,
            jsonb_build_array(jsonb_build_object('missingIncidentId',incident_id,'quantity',100)),'Aide loss');
    exception when others then
        if sqlerrm <> 'LIFECYCLE_FORBIDDEN' then raise; end if;
        rejected := true;
    end;
    if not rejected then raise exception 'Aide resolved permanent loss'; end if;

    -- A normal handover settles the earliest flagged quantity as found, exactly once.
    perform public.record_booking_return(booking.id,gen_random_uuid(),booking.updated_at,
        jsonb_build_array(jsonb_build_object('requestItemId',line_id,'good',100,'damaged',0,'notes','Found in another room')),'');
    reset role;
    select * into booking from public.requests where id=booking.id;

    perform set_config('request.jwt.claim.sub',staff::text,true);
    set local role authenticated;
    rejected := false;
    begin
        perform public.resolve_missing_equipment_loss(booking.id,gen_random_uuid(),booking.updated_at,
            jsonb_build_array(jsonb_build_object('missingIncidentId',incident_id,'quantity',400)),'Excess loss');
    exception when others then
        if sqlerrm <> 'LIFECYCLE_QUANTITY' then raise; end if;
        rejected := true;
    end;
    if not rejected then raise exception 'Admin loss exceeded the unresolved incident'; end if;

    perform public.resolve_missing_equipment_loss(booking.id,gen_random_uuid(),booking.updated_at,
        jsonb_build_array(jsonb_build_object('missingIncidentId',incident_id,'quantity',100)),'Administrator confirmed unrecoverable');

    history := public.get_booking_missing(booking.id);
    if not exists(select 1 from jsonb_array_elements(history->'incidents') entry where entry->>'id'=incident_id::text
        and entry->>'found'='100' and entry->>'loss'='100' and entry->>'unresolved'='100'
        and entry->>'resolutionCount'='2') then
        raise exception 'Found/loss incident history or totals incorrect';
    end if;
    if public.get_booking_missing(booking.id,1,20,'2000-01-01'::timestamptz)->>'total' <> '0' then
        raise exception 'Historical snapshot leaked later investigation';
    end if;
    reset role;

    if not exists(select 1 from public.items where id=equipment.id and total=900 and available=500 and checked_out=400)
        or not exists(select 1 from public.request_fulfillments where request_item_id=line_id and qty_outstanding=400 and qty_loss_resolved=100) then
        raise exception 'Missing/loss inflated stock or settled unreceived quantities';
    end if;

    -- Owners can read their history without receiving private staff profile fields; foreign owners cannot.
    perform set_config('request.jwt.claim.sub',student::text,true);
    set local role authenticated;
    history := public.get_booking_missing(booking.id);
    if history->>'total' <> '2' or history->'incidents'->0->>'actor' <> 'Lab staff' then
        raise exception 'Owner history unavailable or exposes staff identity';
    end if;
    rejected := false;
    begin
        perform public.flag_missing_equipment(booking.id,gen_random_uuid(),booking.updated_at,flag_payload,'');
    exception when others then
        if sqlerrm <> 'LIFECYCLE_FORBIDDEN' then raise; end if;
        rejected := true;
    end;
    if not rejected then raise exception 'Student could flag missing equipment'; end if;

    perform set_config('request.jwt.claim.sub',outsider::text,true);
    rejected := false;
    begin
        perform public.get_booking_missing(booking.id);
    exception when others then
        if sqlerrm <> 'LIFECYCLE_NOT_FOUND' then raise; end if;
        rejected := true;
    end;
    if not rejected then raise exception 'Foreign student read missing history'; end if;
    reset role;

    update public.profiles set is_active=false where id=aide;
    perform set_config('request.jwt.claim.sub',aide::text,true);
    set local role authenticated;
    rejected := false;
    begin
        perform public.get_booking_missing(booking.id);
    exception when others then
        if sqlerrm <> 'LIFECYCLE_FORBIDDEN' then raise; end if;
        rejected := true;
    end;
    if not rejected then raise exception 'Inactive staff read missing history'; end if;
    reset role;

    if has_function_privilege('anon','public.get_booking_missing(uuid,integer,integer,timestamptz)','execute')
        or exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
            where n.nspname='public' and p.proname='get_booking_missing' and p.prosecdef) then
        raise exception 'Missing read public permissions unsafe';
    end if;
end;
$$;

rollback;
