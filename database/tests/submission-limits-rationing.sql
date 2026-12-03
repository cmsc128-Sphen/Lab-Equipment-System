-- Real guarded RPCs, private quotas and policy changes; no persistent fixtures.
begin;

-- Historical compatibility fixture only: production student return entry points are revoked.
grant execute on function public.submit_return_request(uuid,uuid,timestamptz,jsonb,text), les_private.submit_return_request(uuid,uuid,timestamptz,jsonb,text) to authenticated;
do $$
declare
    student uuid := gen_random_uuid();
    other_student uuid := gen_random_uuid();
    staff uuid := gen_random_uuid();
    equipment public.items%rowtype;
    booking public.requests%rowtype;
    saved jsonb;
    replay jsonb;
    reported public.return_requests%rowtype;
    policy_result jsonb;
    payload jsonb;
    key1 uuid := gen_random_uuid();
    key2 uuid := gen_random_uuid();
    policy_key uuid := gen_random_uuid();
    return_key uuid := gen_random_uuid();
    booking_line uuid;
    old_version timestamptz;
    policy_version timestamptz;
    today date := (now() at time zone 'Asia/Manila')::date;
    rejected boolean;
    details text;
    request_count bigint;
    event_count bigint;
begin
    insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
    select identity_id, identity_id || '@up.edu.ph', now(),
        jsonb_build_object('id_number',identity_id::text,'first_name','Quota','last_name','Test')
    from unnest(array[student,other_student,staff]) identity_id;
    update public.profiles set role='admin' where id=staff;
    insert into public.categories(id,name,type) values('quota-equipment','Equipment','equipment');
    insert into public.items(code,name,type,category_id,unit,return_policy,total,available)
    values('QUOTA-EQUIP','Quota equipment','equipment','quota-equipment','pcs','reusable',10000,10000) returning * into equipment;
    payload := jsonb_build_array(jsonb_build_object('inventoryId',equipment.id,'quantity',500));
    update les_private.submission_limits set window_limit=2,daily_limit=3 where kind='booking';
    update les_private.submission_limits set window_limit=1,daily_limit=2 where kind='return';

    perform set_config('request.jwt.claim.sub',student::text,true);
    set local role authenticated;
    saved := public.submit_booking(key1,'Lab','Research',today,today,payload);
    perform public.submit_booking(key2,'Lab','Research',today,today,payload);
    replay := public.submit_booking(key1,'Lab','Research',today,today,payload);
    reset role;
    if replay is distinct from saved || '{"replayed":true}'::jsonb
        or (select count(*) from les_private.submission_allowances where actor_id=student and kind='booking') <> 2 then
        raise exception 'Replay consumed a new booking allowance';
    end if;
    select * into booking from public.requests where id=(saved->>'id')::uuid;
    select count(*) into request_count from public.requests;
    select count(*) into event_count from public.notification_events;

    rejected := false;
    set local role authenticated;
    begin
        perform public.submit_booking(gen_random_uuid(),'Lab','Research',today,today,payload);
    exception when others then
        if sqlerrm <> 'SUBMISSION_RATE_LIMITED' then raise; end if;
        get stacked diagnostics details = pg_exception_detail;
        if (details::jsonb->>'retryAfterSeconds')::integer not between 1 and 600
            or details::jsonb->>'kind' <> 'booking' then raise exception 'Quota retry response invalid'; end if;
        rejected := true;
    end;
    reset role;
    if not rejected or request_count <> (select count(*) from public.requests)
        or event_count <> (select count(*) from public.notification_events) then
        raise exception 'Quota rejection left a booking or notification behind';
    end if;

    -- Invalid submissions do not consume an allowance for a different account.
    perform set_config('request.jwt.claim.sub',other_student::text,true);
    rejected := false;
    set local role authenticated;
    begin
        perform public.submit_booking(gen_random_uuid(),'','Research',today,today,payload);
    exception when others then
        if sqlerrm <> 'BOOKING_DETAILS_INVALID' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected or exists(select 1 from les_private.submission_allowances where actor_id=other_student) then
        raise exception 'Invalid booking consumed quota';
    end if;
    perform set_config('request.jwt.claim.sub',student::text,true);

    -- Raising the short quota cannot bypass the rolling-day allowance.
    update les_private.submission_limits set window_limit=100,daily_limit=2 where kind='booking';
    rejected := false;
    set local role authenticated;
    begin
        perform public.submit_booking(gen_random_uuid(),'Lab','Research',today,today,payload);
    exception when others then
        if sqlerrm <> 'SUBMISSION_RATE_LIMITED' then raise; end if;
        get stacked diagnostics details = pg_exception_detail;
        if (details::jsonb->>'retryAfterSeconds')::integer not between 80000 and 86400 then raise exception 'Daily reset incorrect'; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Daily quota bypassed'; end if;

    perform set_config('request.jwt.claim.sub',other_student::text,true);
    set local role authenticated;
    perform public.submit_booking(gen_random_uuid(),'Lab','Research',today,today,payload);
    reset role;

    -- Enable a per-request cap without changing reservations or old snapshots.
    perform set_config('request.jwt.claim.sub',staff::text,true);
    policy_version := equipment.updated_at;
    set local role authenticated;
    policy_result := public.set_inventory_rationing(equipment.id,policy_key,policy_version,true,200,'Two units per booking','Preserve stock');
    replay := public.set_inventory_rationing(equipment.id,policy_key,policy_version,true,200,'Two units per booking','Preserve stock');
    reset role;
    if replay is distinct from policy_result || '{"replayed":true}'::jsonb then raise exception 'Policy replay failed'; end if;
    if (select count(*) from public.inventory_policy_changes where item_id=equipment.id) <> 1
        or (select available from public.items where id=equipment.id) <> 10000 then raise exception 'Policy altered stock'; end if;

    perform set_config('request.jwt.claim.sub',student::text,true);
    set local role authenticated;
    replay := public.submit_booking(key1,'Lab','Research',today,today,payload);
    reset role;
    if replay->>'reference' <> saved->>'reference' then raise exception 'Old receipt blocked by new policy'; end if;

    rejected := false;
    set local role authenticated;
    begin
        perform public.revise_booking(booking.id,gen_random_uuid(),booking.updated_at,'Revised lab','Research',today,today,payload);
    exception when others then
        if sqlerrm <> 'RATION_LIMIT_EXCEEDED' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected or (select subject from public.requests where id=booking.id) <> 'Lab' then raise exception 'Capped revision saved partial changes'; end if;

    perform set_config('request.jwt.claim.sub',staff::text,true);
    select id into booking_line from public.request_items where request_id=booking.id;
    rejected := false;
    set local role authenticated;
    begin
        perform public.review_booking(booking.id,booking.updated_at,'approved',jsonb_build_array(jsonb_build_object('id',booking_line,'quantity',500)),'','');
    exception when others then
        if sqlerrm <> 'RATION_LIMIT_EXCEEDED' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected or (select reserved from public.items where id=equipment.id) <> 0 then raise exception 'Approval cap bypassed'; end if;
    set local role authenticated;
    perform public.review_booking(booking.id,booking.updated_at,'approved',jsonb_build_array(jsonb_build_object('id',booking_line,'quantity',200)),'','');
    reset role;
    select * into booking from public.requests where id=booking.id;
    set local role authenticated;
    perform public.review_booking(booking.id,booking.updated_at,'ready','[]'::jsonb,'','');
    reset role;
    select * into booking from public.requests where id=booking.id;

    -- A catalog operation key must not be accepted as a new pickup operation.
    rejected := false;
    set local role authenticated;
    begin
        perform public.checkout_booking(booking.id,policy_key,booking.updated_at,
            jsonb_build_array(jsonb_build_object('requestItemId',booking_line,'quantity',200)),'Verified handover');
    exception when others then
        if sqlerrm <> 'LIFECYCLE_OPERATION_CONFLICT' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Pickup accepted an inventory operation key'; end if;

    -- A stricter policy does not revoke an already approved allocation.
    select * into equipment from public.items where id=equipment.id;
    set local role authenticated;
    perform public.set_inventory_rationing(equipment.id,gen_random_uuid(),equipment.updated_at,true,100,'One unit for new approvals','Updated policy');
    perform public.checkout_booking(booking.id,gen_random_uuid(),booking.updated_at,jsonb_build_array(jsonb_build_object('requestItemId',booking_line,'quantity',200)),'Verified pickup');
    reset role;
    select * into booking from public.requests where id=booking.id;
    old_version := booking.updated_at;
    payload := jsonb_build_array(jsonb_build_object('requestItemId',booking_line,'quantity',100));
    perform set_config('request.jwt.claim.sub',student::text,true);
    set local role authenticated;
    saved := public.submit_return_request(booking.id,return_key,old_version,payload);
    replay := public.submit_return_request(booking.id,return_key,old_version,payload);
    reset role;
    if replay is distinct from saved || '{"replayed":true}'::jsonb then raise exception 'Return replay changed receipt'; end if;
    select * into booking from public.requests where id=booking.id;
    select count(*) into event_count from public.notification_events;
    rejected := false;
    set local role authenticated;
    begin
        perform public.submit_return_request(booking.id,gen_random_uuid(),booking.updated_at,payload);
    exception when others then
        if sqlerrm <> 'SUBMISSION_RATE_LIMITED' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected or (select count(*) from public.return_requests where request_id=booking.id) <> 1
        or event_count <> (select count(*) from public.notification_events)
        or (select count(*) from les_private.submission_allowances where actor_id=student and kind='return') <> 1 then
        raise exception 'Return quota left a duplicate report/event/allowance';
    end if;

    if has_function_privilege('authenticated','les_private.submit_booking_core(uuid,text,text,date,date,jsonb)','execute')
        or has_function_privilege('authenticated','les_private.consume_submission_allowance(text,uuid)','execute')
        or has_table_privilege('authenticated','les_private.submission_limits','update') then
        raise exception 'Quota bypass permission exposed';
    end if;
end;
$$;
rollback;
