-- Real SQL mutations and permissions in an isolated transaction. No fixtures survive.
begin;

-- Historical compatibility fixture only: production student return entry points are revoked.
grant execute on function public.submit_return_request(uuid,uuid,timestamptz,jsonb,text), les_private.submit_return_request(uuid,uuid,timestamptz,jsonb,text) to authenticated;

create function pg_temp.reject_lifecycle_delivery() returns trigger language plpgsql as $$
begin
    if current_setting('les_test.reject_return_delivery', true) = 'yes' then
        raise exception 'TEST_RETURN_DELIVERY_FAILURE';
    end if;

    return new;
end;
$$;
create trigger lifecycle_delivery_failure before insert on public.notification_deliveries
for each row execute function pg_temp.reject_lifecycle_delivery();

do $$
declare
    student uuid;
    staff uuid;
    other_student uuid := gen_random_uuid();
    equipment public.items%rowtype;
    chemical public.items%rowtype;
    booking public.requests%rowtype;
    equipment_line uuid;
    chemical_line uuid;
    submission jsonb;
    allocations jsonb;
    pickup_lines jsonb;
    pickup_operation uuid := gen_random_uuid();
    return_operation uuid := gen_random_uuid();
    saved_pickup jsonb;
    saved_return jsonb;
    replay jsonb;
    original_version timestamptz;
    return_version timestamptz;
    before_stock jsonb;
    after_stock jsonb;
    ledger_count integer;
    row_count integer;
    statement text;
    check_case record;
    inspection uuid := gen_random_uuid();
    reported public.return_request_items%rowtype;
begin
    select id into strict student from public.profiles where id_number = 'MOCK-STUDENT-001';
    select id into strict staff from public.profiles where id_number = 'MOCK-ADMIN-001';
    select * into strict equipment from public.items where code = 'TEST-BEAKER';

    insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
    values (other_student, other_student::text || '@up.edu.ph', now(),
        jsonb_build_object('id_number', 'LIFECYCLE-' || other_student, 'first_name', 'Other', 'last_name', 'Student'));

    insert into public.categories (id, name, type) values ('lifecycle-chemicals', 'Lifecycle chemicals', 'chemical');
    insert into public.items (code, name, type, category_id, unit, return_policy, total, available)
    values ('LIFECYCLE-CHEM', 'Lifecycle ethanol', 'chemical', 'lifecycle-chemicals', 'mL', 'consumable_reconcile', 50000, 50000)
    returning * into chemical;

    update public.profiles set is_on_duty = false where is_on_duty;

    if has_function_privilege('anon', 'public.checkout_booking(uuid,uuid,timestamptz,jsonb,text)', 'EXECUTE')
        or has_function_privilege('anon', 'public.submit_return_request(uuid,uuid,timestamptz,jsonb,text)', 'EXECUTE')
        or has_function_privilege('authenticated', 'les_private.enqueue_return_notification(uuid)', 'EXECUTE') then
        raise exception 'Lifecycle grants expose a mutation or internal producer';
    end if;

    perform set_config('request.jwt.claim.sub', '', true);

    begin
        perform public.checkout_booking(null, null, null, null);
        raise exception 'Signed-out pickup accepted';
    exception when raise_exception then
        if sqlerrm <> 'LIFECYCLE_FORBIDDEN' then raise; end if;
    end;

    perform set_config('request.jwt.claim.sub', student::text, true);

    set local role authenticated;

    submission := public.submit_booking(gen_random_uuid(), 'Lifecycle test', 'Research',
        (now() at time zone 'Asia/Manila')::date, (now() at time zone 'Asia/Manila')::date + 1,
        jsonb_build_array(jsonb_build_object('inventoryId', equipment.id, 'quantity', 400),
            jsonb_build_object('inventoryId', chemical.id, 'quantity', 25000)));

    reset role;

    select * into strict booking from public.requests where id = (submission->>'id')::uuid;
    select id into equipment_line from public.request_items where request_id = booking.id and item_id = equipment.id;
    select id into chemical_line from public.request_items where request_id = booking.id and item_id = chemical.id;
    select jsonb_agg(jsonb_build_object('id', id, 'quantity', qty_requested)) into allocations
    from public.request_items where request_id = booking.id;

    perform set_config('request.jwt.claim.sub', staff::text, true);

    set local role authenticated;

    perform public.review_booking(booking.id, booking.updated_at, 'approved', allocations, '', '');

    reset role;

    select * into booking from public.requests where id = booking.id;

    set local role authenticated;

    perform public.review_booking(booking.id, booking.updated_at, 'ready', '[]'::jsonb, '', '');

    reset role;

    select * into booking from public.requests where id = booking.id;
    original_version := booking.updated_at;
    pickup_lines := jsonb_build_array(jsonb_build_object('requestItemId', equipment_line, 'quantity', 300),
        jsonb_build_object('requestItemId', chemical_line, 'quantity', 12550));

    -- Malformed intent, stale pages and wrong roles must not issue any stock.
    perform set_config('request.jwt.claim.sub', student::text, true);

    begin
        perform public.checkout_booking(booking.id, pickup_operation, original_version, pickup_lines);
        raise exception 'Student pickup accepted';
    exception when raise_exception then
        if sqlerrm <> 'LIFECYCLE_FORBIDDEN' then raise; end if;
    end;

    perform set_config('request.jwt.claim.sub', staff::text, true);
    select jsonb_agg(to_jsonb(i) order by i.id) into before_stock from public.items i where id in (equipment.id, chemical.id);

    for check_case in select * from (values
        ('LIFECYCLE_STALE', original_version - interval '1 second', pickup_lines),
        ('LIFECYCLE_INVALID', original_version, pickup_lines || pickup_lines),
        ('LIFECYCLE_INVALID', original_version, pickup_lines), -- A reduced handover needs notes in the guarded RPC too.
        ('LIFECYCLE_QUANTITY', original_version, jsonb_build_array(
            jsonb_build_object('requestItemId', equipment_line, 'quantity', 300),
            jsonb_build_object('requestItemId', chemical_line, 'quantity', 25001))),
        ('LIFECYCLE_QUANTITY', original_version, jsonb_build_array(
            jsonb_build_object('requestItemId', equipment_line, 'quantity', 250),
            jsonb_build_object('requestItemId', chemical_line, 'quantity', 12550)))
    ) as cases(code, version, items) loop
        begin
            perform public.checkout_booking(booking.id, gen_random_uuid(), check_case.version, check_case.items);
            raise exception 'Expected pickup rejection %', check_case.code;
        exception when raise_exception then
            if sqlerrm <> check_case.code then raise; end if;
        end;
    end loop;

    select jsonb_agg(to_jsonb(i) order by i.id) into after_stock from public.items i where id in (equipment.id, chemical.id);

    if before_stock is distinct from after_stock or exists (select 1 from public.request_fulfillments where request_id = booking.id) then
        raise exception 'Rejected pickup left partial stock or fulfillment';
    end if;

    set local role authenticated;

    saved_pickup := public.checkout_booking(booking.id, pickup_operation, original_version, pickup_lines, 'Verified physical pickup');

    reset role;

    select * into booking from public.requests where id = booking.id;

    if booking.status <> 'claimed' or booking.updated_at <= original_version
        or saved_pickup->>'reference' <> submission->>'reference'
        or (select available from public.items where id = equipment.id) <> equipment.available - 300
        or (select reserved from public.items where id = equipment.id) <> 0
        or (select checked_out from public.items where id = equipment.id) <> 300
        or (select total from public.items where id = chemical.id) <> 37450
        or (select available from public.items where id = chemical.id) <> 37450
        or (select checked_out from public.items where id = chemical.id) <> 0
        or (select qty_outstanding from public.request_fulfillments where request_item_id = equipment_line) <> 300
        or (select qty_outstanding from public.request_fulfillments where request_item_id = chemical_line) <> 0
        or (select qty_approved from public.request_items where id = equipment_line) <> 400 then
        raise exception 'Pickup lost snapshots, reservation releases, consumption or outstanding balances';
    end if;

    select count(*) into ledger_count from public.stock_movements where request_id = booking.id;

    set local role authenticated;

    replay := public.checkout_booking(booking.id, pickup_operation, original_version, pickup_lines, 'Verified physical pickup');

    reset role;

    if replay is distinct from saved_pickup || '{"replayed":true}'::jsonb
        or (select count(*) from public.stock_movements where request_id = booking.id) <> ledger_count then
        raise exception 'Pickup replay duplicated an issue or lost its original result';
    end if;

    begin
        perform public.checkout_booking(booking.id, pickup_operation, original_version, pickup_lines, 'Changed intent');
        raise exception 'Reused pickup key accepted changed notes';
    exception when raise_exception then
        if sqlerrm <> 'LIFECYCLE_OPERATION_CONFLICT' then raise; end if;
    end;

    -- Another student cannot report a return for this loan, even knowing its version and line IDs.
    perform set_config('request.jwt.claim.sub', other_student::text, true);

    begin
        perform public.submit_return_request(booking.id, gen_random_uuid(), booking.updated_at,
            jsonb_build_array(jsonb_build_object('requestItemId', equipment_line, 'quantity', 100)));
        raise exception 'Foreign return accepted';
    exception when raise_exception then
        if sqlerrm <> 'LIFECYCLE_NOT_FOUND' then raise; end if;
    end;

    perform set_config('request.jwt.claim.sub', student::text, true);

    begin
        perform public.submit_return_request(booking.id, gen_random_uuid(), booking.updated_at,
            jsonb_build_array(jsonb_build_object('requestItemId', chemical_line, 'quantity', 100)));
        raise exception 'Consumed chemical return accepted';
    exception when raise_exception then
        if sqlerrm <> 'LIFECYCLE_QUANTITY' then raise; end if;
    end;

    return_version := booking.updated_at;

    set local role authenticated;

    saved_return := public.submit_return_request(booking.id, return_operation, return_version,
        jsonb_build_array(jsonb_build_object('requestItemId', equipment_line, 'quantity', 100, 'condition', 'damaged')), 'Reported condition only');

    replay := public.submit_return_request(booking.id, return_operation, return_version,
        jsonb_build_array(jsonb_build_object('requestItemId', equipment_line, 'quantity', 100, 'condition', 'damaged')), 'Reported condition only');

    reset role;

    if replay is distinct from saved_return || '{"replayed":true}'::jsonb
        or (select count(*) from public.return_requests where request_id = booking.id) <> 1
        or (select qty_outstanding from public.request_fulfillments where request_item_id = equipment_line) <> 300
        or (select checked_out from public.items where id = equipment.id) <> 300
        or (select available from public.items where id = equipment.id) <> equipment.available - 300 then
        raise exception 'Return report changed physical stock, outstanding or created duplicates';
    end if;

    if not exists (select 1 from public.notification_events e join public.notification_deliveries d on d.event_id = e.id
        where e.event_type = 'return.submitted' and e.occurrence_id = (saved_return->>'returnId')::uuid
            and e.payload #>> '{return,reference}' = saved_return->>'reference'
            and (e.payload #>> '{return,items,0,reported}')::bigint = 100
            and d.recipient_profile_id is null and d.status = 'queued') then
        raise exception 'Return event snapshot or no-staff fallback missing';
    end if;

    select * into booking from public.requests where id = booking.id;

    begin
        perform public.submit_return_request(booking.id, gen_random_uuid(), booking.updated_at,
            jsonb_build_array(jsonb_build_object('requestItemId', equipment_line, 'quantity', 300)));
        raise exception 'Overlapping active return accepted';
    exception when raise_exception then
        if sqlerrm <> 'LIFECYCLE_QUANTITY' then raise; end if;
    end;

    -- A second partial return uses a separate occurrence ID; no stock is replenished by either report.
    perform public.submit_return_request(booking.id, gen_random_uuid(), booking.updated_at,
        jsonb_build_array(jsonb_build_object('requestItemId', equipment_line, 'quantity', 200)));

    if (select count(*) from public.return_requests where request_id = booking.id) <> 2
        or (select count(*) from public.notification_events where request_id = booking.id and event_type = 'return.submitted') <> 2 then
        raise exception 'Later partial return did not retain its own identity';
    end if;

    -- These are schema checks, not an implemented inspection RPC. A not-received piece remains outstanding.
    select * into reported from public.return_request_items where return_request_id = (saved_return->>'returnId')::uuid;

    insert into public.return_inspections (id, return_request_id, inspected_by, operation_id)
    values (inspection, reported.return_request_id, staff, gen_random_uuid());

    begin
        insert into public.return_inspection_items (return_item_id, inspection_id, return_request_id, unit,
            qty_reported, qty_good, qty_damaged, qty_not_received)
        values (reported.id, inspection, reported.return_request_id, reported.unit, reported.qty_reported, 100, 100, 0);
        raise exception 'Inspection quantities exceeded report';
    exception when check_violation then null;
    end;

    insert into public.return_inspection_items (return_item_id, inspection_id, return_request_id, unit,
        qty_reported, qty_good, qty_damaged, qty_not_received)
    values (reported.id, inspection, reported.return_request_id, reported.unit, reported.qty_reported, 0, 0, 100);

    -- A late outbox failure must roll back the header, lines, request version and operation receipt together.
    update public.return_requests set status = 'inspected' where id = reported.return_request_id;

    if (select updated_at from public.return_requests where id = reported.return_request_id)
        <= (saved_return->>'returnUpdatedAt')::timestamptz then
        raise exception 'Return version did not advance';
    end if;

    select * into booking from public.requests where id = booking.id;

    return_version := booking.updated_at;

    perform set_config('les_test.reject_return_delivery', 'yes', true);

    begin
        perform public.submit_return_request(booking.id, gen_random_uuid(), booking.updated_at,
            jsonb_build_array(jsonb_build_object('requestItemId', equipment_line, 'quantity', 100)));
        raise exception 'Return succeeded with a broken outbox';
    exception when raise_exception then
        if sqlerrm <> 'TEST_RETURN_DELIVERY_FAILURE' then raise; end if;
    end;

    perform set_config('les_test.reject_return_delivery', 'no', true);

    if (select count(*) from public.return_requests where request_id = booking.id) <> 2
        or (select updated_at from public.requests where id = booking.id) <> return_version
        or (select count(*) from public.lifecycle_operations where request_id = booking.id and kind = 'submit_return') <> 2
        or (select count(*) from public.notification_events where request_id = booking.id and event_type = 'return.submitted') <> 2 then
        raise exception 'Outbox failure left a partial return or replay receipt';
    end if;

    -- RLS shows only the owner/staff, while raw writes and internal helpers stay inaccessible.
    perform set_config('request.jwt.claim.sub', other_student::text, true);

    set local role authenticated;

    select count(*) into row_count from public.return_requests where request_id = booking.id;

    if row_count <> 0 or exists (select 1 from public.request_fulfillments where request_id = booking.id)
        or exists (select 1 from public.return_inspection_items where inspection_id = inspection) then
        raise exception 'Foreign student can read lifecycle data';
    end if;

    perform set_config('request.jwt.claim.sub', student::text, true);

    if (select count(*) from public.return_requests where request_id = booking.id) <> 2 then
        raise exception 'Owner cannot read saved returns';
    end if;

    foreach statement in array array[
        'insert into public.return_requests default values',
        'update public.request_fulfillments set qty_returned_good = qty_issued',
        'delete from public.lifecycle_operations',
        'insert into public.return_inspections default values'
    ] loop
        begin
            execute statement;
            raise exception 'Direct lifecycle write accepted';
        exception when insufficient_privilege then null;
        end;
    end loop;

    reset role;

    begin
        update public.lifecycle_operations set payload = '{}'::jsonb where operation_id = pickup_operation;
        raise exception 'Replay receipt was rewritten';
    exception when check_violation then null;
    end;
end;
$$;

rollback;
