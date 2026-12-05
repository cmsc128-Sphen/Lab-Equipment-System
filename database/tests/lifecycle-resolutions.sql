-- Disposable fixtures: exercise guarded operations as authenticated users, then roll back.
begin;

-- Historical compatibility fixture only: production student return entry points are revoked.
grant execute on function public.submit_return_request(uuid,uuid,timestamptz,jsonb,text), les_private.submit_return_request(uuid,uuid,timestamptz,jsonb,text) to authenticated;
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

    -- A student can report, but cannot verify their own quantities or alter stock.
    perform set_config('request.jwt.claim.sub',student::text,true);
    set local role authenticated;
    saved := public.submit_return_request(booking.id,gen_random_uuid(),booking.updated_at,
        jsonb_build_array(jsonb_build_object('requestItemId',equipment_line,'quantity',500)));
    reset role;
    select * into returned from public.return_requests where id=(saved->>'returnId')::uuid;
    select id into return_line from public.return_request_items where return_request_id=returned.id;
    payload := jsonb_build_array(jsonb_build_object('returnItemId',return_line,'good',200,'damaged',200,'notReceived',100,'notes','Two damaged; one absent'));
    op := gen_random_uuid();
    old_version := returned.updated_at;
    rejected := false;
    set local role authenticated;
    begin
        perform public.inspect_return_request(returned.id,op,old_version,payload);
    exception when others then
        if sqlerrm <> 'LIFECYCLE_FORBIDDEN' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Student inspection allowed'; end if;

    perform set_config('request.jwt.claim.sub',staff::text,true);
    -- Rejected inspection attempts roll back their partially inserted observation header.
    rejected := false;
    set local role authenticated;
    begin
        perform public.inspect_return_request(returned.id,gen_random_uuid(),old_version,
            jsonb_build_array(jsonb_build_object('returnItemId',return_line,'good',200,'damaged',200,'notReceived',0,'notes','Wrong total')));
    exception when others then
        if sqlerrm <> 'LIFECYCLE_QUANTITY' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected or exists(select 1 from public.return_inspections where return_request_id=returned.id) then
        raise exception 'Invalid inspection left an observation behind';
    end if;
    rejected := false;
    set local role authenticated;
    begin
        perform public.inspect_return_request(returned.id,gen_random_uuid(),old_version,
            jsonb_build_array(jsonb_build_object('returnItemId',return_line,'good',200,'damaged',200,'notReceived',100)));
    exception when others then
        if sqlerrm <> 'LIFECYCLE_INVALID' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Damaged/not-received findings accepted without notes'; end if;

    set local role authenticated;
    saved := public.inspect_return_request(returned.id,op,old_version,payload,'Physical inspection');
    replay := public.inspect_return_request(returned.id,op,old_version,payload,'Physical inspection');
    reset role;
    if replay is distinct from saved || '{"replayed":true}'::jsonb then raise exception 'Inspection replay changed receipt'; end if;
    select * into booking from public.requests where id=booking.id;
    select * into equipment from public.items where id=equipment.id;
    if booking.status <> 'claimed' or equipment.available <> 700 or equipment.checked_out <> 100 or equipment.unusable <> 200
        or (select qty_outstanding from public.request_fulfillments where request_item_id=equipment_line) <> 100
        or (select count(*) from public.stock_movements where operation_id=op) <> 1 then
        raise exception 'Inspection violated physical/outstanding/combined-ledger accounting';
    end if;

    -- An inspected partial report must not prevent a later report of the remaining unit.
    perform set_config('request.jwt.claim.sub',student::text,true);
    set local role authenticated;
    saved := public.submit_return_request(booking.id,gen_random_uuid(),booking.updated_at,
        jsonb_build_array(jsonb_build_object('requestItemId',equipment_line,'quantity',100)));
    reset role;
    select * into returned from public.return_requests where id=(saved->>'returnId')::uuid;
    select id into return_line from public.return_request_items where return_request_id=returned.id;
    perform set_config('request.jwt.claim.sub',staff::text,true);
    set local role authenticated;
    perform public.inspect_return_request(returned.id,gen_random_uuid(),returned.updated_at,
        jsonb_build_array(jsonb_build_object('returnItemId',return_line,'good',0,'damaged',0,'notReceived',100,'notes','Not presented')));
    reset role;
    if (select qty_outstanding from public.request_fulfillments where request_item_id=equipment_line) <> 100 then
        raise exception 'Absent unit erased an outstanding balance';
    end if;

    -- Missing is an investigation flag; only admin loss settles it without a receipt.
    select * into booking from public.requests where id=booking.id;
    set local role authenticated;
    perform public.flag_missing_equipment(booking.id,gen_random_uuid(),booking.updated_at,
        jsonb_build_array(jsonb_build_object('requestItemId',equipment_line,'quantity',100,'notes','Investigate missing unit')));
    reset role;
    select * into missing from public.missing_incidents where request_id=booking.id;
    select * into booking from public.requests where id=booking.id;
    perform set_config('request.jwt.claim.sub',aide::text,true);
    rejected := false;
    set local role authenticated;
    begin
        perform public.resolve_missing_equipment_loss(booking.id,gen_random_uuid(),booking.updated_at,
            jsonb_build_array(jsonb_build_object('missingIncidentId',missing.id,'quantity',100)),'Authorized test loss');
    exception when others then
        if sqlerrm <> 'LIFECYCLE_FORBIDDEN' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Lab aide wrote off a loss'; end if;
    perform set_config('request.jwt.claim.sub',staff::text,true);
    set local role authenticated;
    perform public.resolve_missing_equipment_loss(booking.id,gen_random_uuid(),booking.updated_at,
        jsonb_build_array(jsonb_build_object('missingIncidentId',missing.id,'quantity',100)),'Authorized test loss');
    reset role;
    if (select qty_outstanding from public.request_fulfillments where request_item_id=equipment_line) <> 0
        or (select status from public.requests where id=booking.id) <> 'claimed' then
        raise exception 'Loss did not settle only equipment; chemical usage still required';
    end if;

    -- Partial repair and disposal resolve the source incident independently of the loan.
    select * into damage from public.damage_incidents where item_id=equipment.id;
    select * into equipment from public.items where id=equipment.id;
    -- Operation IDs cannot be reused across request and inventory receipt stores.
    rejected := false;
    set local role authenticated;
    begin
        perform public.resolve_damaged_inventory(equipment.id,damage.id,op,damage.updated_at,equipment.updated_at,'repair',100,'Cross-domain reuse');
    exception when others then
        if sqlerrm <> 'LIFECYCLE_OPERATION_CONFLICT' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Operation reused across domains'; end if;

    op := gen_random_uuid();
    old_version := damage.updated_at;
    set local role authenticated;
    saved := public.resolve_damaged_inventory(equipment.id,damage.id,op,old_version,equipment.updated_at,'repair',100,'Verified repair');
    replay := public.resolve_damaged_inventory(equipment.id,damage.id,op,old_version,equipment.updated_at,'repair',100,'Verified repair');
    reset role;
    if replay is distinct from saved || '{"replayed":true}'::jsonb then raise exception 'Repair replay changed result'; end if;
    select * into damage from public.damage_incidents where id=damage.id;
    select * into equipment from public.items where id=equipment.id;
    if damage.qty_unresolved <> 100 or equipment.available <> 800 or equipment.unusable <> 100 then raise exception 'Partial repair inflated stock'; end if;
    if (select count(*) from public.inventory_audit_events where item_id=equipment.id and operation_id=op) <> 1
        or not exists(select 1 from public.inventory_audit_events where item_id=equipment.id and operation_id=op
            and action='repaired' and details->>'quantity'='100'
            and before_state->>'unusable'='200' and after_state->>'unusable'='100') then
        raise exception 'Repair audit is missing, duplicated, or has incorrect balances';
    end if;
    set local role authenticated;
    perform public.resolve_damaged_inventory(equipment.id,damage.id,gen_random_uuid(),damage.updated_at,equipment.updated_at,'dispose',100,'Irreparable unit');
    reset role;
    select * into equipment from public.items where id=equipment.id;
    if equipment.available <> 800 or equipment.total <> 800 or equipment.unusable <> 0 or equipment.checked_out <> 0 then
        raise exception 'Disposal or loss credited available stock';
    end if;
    if (select count(*) from public.inventory_audit_events where item_id=equipment.id and action='disposed'
        and source='damage_resolutions' and before_state->>'unusable'='100' and after_state->>'unusable'='0') <> 1 then
        raise exception 'Damage disposal audit is missing or incorrect';
    end if;

    -- Chemical measurements never restock already issued chemicals; corrections remain immutable.
    select * into booking from public.requests where id=booking.id;
    rejected := false;
    set local role authenticated;
    begin
        perform public.record_chemical_usage(booking.id,gen_random_uuid(),booking.updated_at,
            jsonb_build_array(jsonb_build_object('requestItemId',chemical_line,'used',9000,'discarded',2000)));
    exception when others then
        if sqlerrm <> 'LIFECYCLE_QUANTITY' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected or exists(select 1 from public.chemical_usage_records where request_id=booking.id) then
        raise exception 'Invalid usage committed partial accounting';
    end if;

    set local role authenticated;
    saved := public.record_chemical_usage(booking.id,gen_random_uuid(),booking.updated_at,
        jsonb_build_array(jsonb_build_object('requestItemId',chemical_line,'used',7500,'discarded',2500)));
    reset role;
    select * into usage from public.chemical_usage_records where request_id=booking.id;
    if saved->>'bookingStatus' <> 'closed' then raise exception 'Settled booking did not close'; end if;
    perform set_config('request.jwt.claim.sub',aide::text,true);
    rejected := false;
    set local role authenticated;
    begin
        perform public.correct_chemical_usage(booking.id,usage.id,gen_random_uuid(),usage.updated_at,8000,2000,'Unauthorized correction');
    exception when others then
        if sqlerrm <> 'LIFECYCLE_FORBIDDEN' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected or (select count(*) from public.chemical_usage_revisions where usage_id=usage.id) <> 1 then
        raise exception 'Lab aide corrected chemical usage';
    end if;

    perform set_config('request.jwt.claim.sub',staff::text,true);
    set local role authenticated;
    perform public.correct_chemical_usage(booking.id,usage.id,gen_random_uuid(),usage.updated_at,8000,2000,'Corrected measurement');
    reset role;
    if (select count(*) from public.chemical_usage_revisions where usage_id=usage.id) <> 2
        or before_chemical is distinct from (select to_jsonb(i) from public.items i where id=chemical.id) then
        raise exception 'Chemical correction edited history or stock';
    end if;

    -- Every new public RPC is an invoker, helpers are inaccessible, direct writes are denied.
    if has_function_privilege('authenticated','les_private.operation_receipt(text,uuid,jsonb)','execute')
        or has_function_privilege('authenticated','les_private.submit_return_request_core(uuid,uuid,timestamptz,jsonb,text)','execute') then
        raise exception 'Private guard bypass exposed';
    end if;
    if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname in ('inspect_return_request','flag_missing_equipment','resolve_missing_equipment_loss',
            'resolve_damaged_inventory','record_chemical_usage','correct_chemical_usage','set_inventory_rationing')
        and (p.prosecdef or has_function_privilege('anon',p.oid,'execute'))) then
        raise exception 'New RPC authorization boundary is unsafe';
    end if;

    perform set_config('request.jwt.claim.sub',outsider::text,true);
    set local role authenticated;
    if exists(select 1 from public.return_requests where request_id=booking.id)
        or exists(select 1 from public.missing_incidents where request_id=booking.id)
        or exists(select 1 from public.chemical_usage_records where request_id=booking.id) then
        raise exception 'Foreign student read lifecycle data';
    end if;
    reset role;
end;
$$;
rollback;
