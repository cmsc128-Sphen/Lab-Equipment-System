-- Disposable fixtures: exercise guarded operations as authenticated users, then roll back.
begin;

do $$
declare
    student uuid := gen_random_uuid();
    staff uuid := gen_random_uuid();
    aide uuid := gen_random_uuid();
    outsider uuid := gen_random_uuid();
    equipment public.items%rowtype;
    chemical public.items%rowtype;
    booking public.requests%rowtype;
    returned public.return_requests%rowtype;
    damage public.damage_incidents%rowtype;
    missing public.missing_incidents%rowtype;
    usage public.chemical_usage_records%rowtype;
    equipment_line uuid;
    chemical_line uuid;
    return_line uuid;
    saved jsonb;
    replay jsonb;
    payload jsonb;
    op uuid;
    old_version timestamptz;
    ledger_count bigint;
    before_chemical jsonb;
    rejected boolean;
begin
    insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
    select identity_id, identity_id || '@up.edu.ph', now(),
        jsonb_build_object('id_number',identity_id::text,'first_name','Lifecycle','last_name','Test')
    from unnest(array[student,staff,aide,outsider]) identity_id;
    update public.profiles set role = 'admin' where id = staff;
    update public.profiles set role = 'lab_aid' where id = aide;
    insert into public.categories(id,name,type) values('resolution-equipment','Equipment','equipment'),('resolution-chemicals','Chemicals','chemical');
    insert into public.items(code,name,type,category_id,unit,return_policy,total,available)
    values('RES-EQUIP','Resolution equipment','equipment','resolution-equipment','pcs','reusable',1000,1000) returning * into equipment;
    insert into public.items(code,name,type,category_id,unit,return_policy,total,available)
    values('RES-CHEM','Resolution chemical','chemical','resolution-chemicals','mL','consumable_reconcile',20000,20000) returning * into chemical;

    perform set_config('request.jwt.claim.sub',student::text,true);
    set local role authenticated;
    saved := public.submit_booking(gen_random_uuid(),'Lab','Research',(now() at time zone 'Asia/Manila')::date,
        (now() at time zone 'Asia/Manila')::date,jsonb_build_array(
            jsonb_build_object('inventoryId',equipment.id,'quantity',600),jsonb_build_object('inventoryId',chemical.id,'quantity',10000)));
    reset role;
    select * into booking from public.requests where id = (saved->>'id')::uuid;
    select id into equipment_line from public.request_items where request_id=booking.id and item_id=equipment.id;
    select id into chemical_line from public.request_items where request_id=booking.id and item_id=chemical.id;
    perform set_config('request.jwt.claim.sub',staff::text,true);
    set local role authenticated;
    perform public.review_booking(booking.id,booking.updated_at,'approved',jsonb_build_array(
        jsonb_build_object('id',equipment_line,'quantity',600),jsonb_build_object('id',chemical_line,'quantity',10000)),'','');
    reset role;
    select * into booking from public.requests where id=booking.id;
    set local role authenticated;
    perform public.review_booking(booking.id,booking.updated_at,'ready','[]'::jsonb,'','');
    reset role;
    select * into booking from public.requests where id=booking.id;
    set local role authenticated;
    saved := public.checkout_booking(booking.id,gen_random_uuid(),booking.updated_at,jsonb_build_array(
        jsonb_build_object('requestItemId',equipment_line,'quantity',500),jsonb_build_object('requestItemId',chemical_line,'quantity',10000)),
        'One allocated unit not collected');
    reset role;
    select * into booking from public.requests where id=booking.id;
    select to_jsonb(i) into before_chemical from public.items i where id=chemical.id;

    -- Production permissions must deny direct student initiation, even outside Express.
    if has_function_privilege('authenticated','public.submit_return_request(uuid,uuid,timestamptz,jsonb,text)','execute') then
        raise exception 'Student return initiation remains exposed';
    end if;
    payload := jsonb_build_array(jsonb_build_object('requestItemId',equipment_line,'good',200,'damaged',100,'notes','One cracked'));
    op := gen_random_uuid();
    old_version := booking.updated_at;
    perform set_config('request.jwt.claim.sub',student::text,true);
    set local role authenticated;
    begin
        perform public.record_booking_return(booking.id,op,old_version,payload);
        raise exception 'Student recorded a physical return';
    exception when raise_exception then
        if sqlerrm <> 'LIFECYCLE_FORBIDDEN' then raise; end if;
    end;
    reset role;
    perform set_config('request.jwt.claim.sub',aide::text,true);
    set local role authenticated;
    saved := public.record_booking_return(booking.id,op,old_version,payload,'Physical handover');
    replay := public.record_booking_return(booking.id,op,old_version,payload,'Physical handover');
    reset role;
    if not (replay->>'replayed')::boolean or saved->>'returnId' <> replay->>'returnId' then raise exception 'Return replay duplicated'; end if;
    if (select qty_outstanding from public.request_fulfillments where request_item_id=equipment_line) <> 200 then raise exception 'Partial handover closed outstanding'; end if;
    if (select source from public.return_requests where id=(saved->>'returnId')::uuid) <> 'staff_handover'
        or (select recorded_by from public.return_requests where id=(saved->>'returnId')::uuid) <> aide then raise exception 'Staff audit source missing'; end if;
    if exists(select 1 from public.notification_events where request_id=booking.id and event_type='return.submitted') then raise exception 'Handover alerted staff to student submission'; end if;
    if (select checked_out from public.items where id=equipment.id) <> 200
        or (select unusable from public.items where id=equipment.id) <> 100 then raise exception 'Incorrect good/damaged stock'; end if;
    if (select count(*) from public.return_inspections where return_request_id=(saved->>'returnId')::uuid) <> 1 then raise exception 'Repeated inspection'; end if;

    -- Different actor with the old version cannot process the same handover again.
    perform set_config('request.jwt.claim.sub',staff::text,true);
    set local role authenticated;
    begin
        perform public.record_booking_return(booking.id,gen_random_uuid(),old_version,payload,'Concurrent handover');
        raise exception 'Stale handover accepted';
    exception when raise_exception then
        if sqlerrm <> 'LIFECYCLE_STALE' then raise; end if;
    end;
    reset role;
    select * into booking from public.requests where id=booking.id;
    set local role authenticated;
    begin
        perform public.record_booking_return(booking.id,gen_random_uuid(),booking.updated_at,
            jsonb_build_array(jsonb_build_object('requestItemId',equipment_line,'good',300,'damaged',0)));
        raise exception 'Excess handover accepted';
    exception when raise_exception then
        if sqlerrm <> 'LIFECYCLE_QUANTITY' then raise; end if;
    end;
    reset role;
    if (select count(*) from public.return_requests where request_id=booking.id) <> 1 then raise exception 'Rejected handover left an audit orphan'; end if;
    select * into booking from public.requests where id=booking.id;
    set local role authenticated;
    perform public.record_booking_return(booking.id,gen_random_uuid(),booking.updated_at,
        jsonb_build_array(jsonb_build_object('requestItemId',equipment_line,'good',200,'damaged',0)));
    reset role;
    if (select qty_outstanding from public.request_fulfillments where request_item_id=equipment_line) <> 0 then raise exception 'Later physical handover not settled'; end if;
    if (select status from public.requests where id=booking.id) <> 'claimed' then raise exception 'Unreconciled chemicals closed'; end if;
    select * into booking from public.requests where id=booking.id;
    set local role authenticated;
    perform public.record_chemical_usage(booking.id,gen_random_uuid(),booking.updated_at,
        jsonb_build_array(jsonb_build_object('requestItemId',chemical_line,'used',8000,'discarded',2000)));
    reset role;
    if (select status from public.requests where id=booking.id) <> 'closed' then raise exception 'Final obligations did not close'; end if;
end;
$$;
rollback;
