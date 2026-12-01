-- Pending edits, staff review conflicts and recovery share one isolated transaction.
begin;

do $$
declare
    student uuid;
    staff uuid;
    other_student uuid := gen_random_uuid();
    beaker public.items%rowtype;
    flask public.items%rowtype;
    added uuid;
    original_items jsonb;
    revised_items jsonb;
    saved jsonb;
    replay jsonb;
    before_edit public.requests%rowtype;
    after_edit public.requests%rowtype;
    revision public.request_revisions%rowtype;
    retained_line uuid;
    allocations jsonb;
    rejection record;
    statement text;
    submission_key uuid := gen_random_uuid();
    operation_id uuid := gen_random_uuid();
    today date := (now() at time zone 'Asia/Manila')::date;
begin
    select id into strict student from public.profiles where id_number = 'MOCK-STUDENT-001';
    select id into strict staff from public.profiles where id_number = 'MOCK-ADMIN-001';
    select * into strict beaker from public.items where code = 'TEST-BEAKER';
    select * into strict flask from public.items where code = 'TEST-FLASK';

    insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
    values (other_student, other_student::text || '@up.edu.ph', now(),
        jsonb_build_object('id_number', 'MOCK-STUDENT-REVISION', 'first_name', 'Test', 'last_name', 'Account'));

    insert into public.items (code, name, type, category_id, unit, return_policy, total, available)
    values ('TEST-PIPETTE', 'Test pipette', beaker.type, beaker.category_id, 'pcs', beaker.return_policy, 100, 100)
    returning id into added;

    if has_function_privilege('anon', 'public.revise_booking(uuid,uuid,timestamptz,text,text,date,date,jsonb)', 'EXECUTE')
        or has_function_privilege('anon', 'les_private.revise_booking(uuid,uuid,timestamptz,text,text,date,date,jsonb)', 'EXECUTE') then
        raise exception 'Anonymous execution must be revoked';
    end if;

    perform set_config('request.jwt.claim.sub', '', true);

    begin
        perform public.revise_booking(null, null, null, null, null, null, null, null);
        raise exception 'Expected signed-out rejection';
    exception when raise_exception then
        if sqlerrm <> 'BOOKING_FORBIDDEN' then raise; end if;
    end;

    perform set_config('request.jwt.claim.sub', staff::text, true);

    begin
        perform public.revise_booking(null, null, null, null, null, null, null, null);
        raise exception 'Expected staff rejection';
    exception when raise_exception then
        if sqlerrm <> 'BOOKING_FORBIDDEN' then raise; end if;
    end;

    select jsonb_agg(jsonb_build_object('inventoryId', id, 'quantity', 100) order by id)
    into original_items from (values (beaker.id), (flask.id)) lines(id);

    select jsonb_agg(jsonb_build_object('inventoryId', id, 'quantity', quantity) order by id)
    into revised_items from (values (beaker.id, 200), (added, 100)) lines(id, quantity);

    perform set_config('request.jwt.claim.sub', student::text, true);

    saved := public.submit_booking(submission_key, 'Original subject', 'Research', today, today + 1, original_items);

    select * into strict before_edit from public.requests where id = (saved->>'id')::uuid;
    select id into strict retained_line from public.request_items where request_id = before_edit.id and item_id = beaker.id;

    saved := public.revise_booking(before_edit.id, operation_id, before_edit.updated_at,
        ' Revised subject ', ' Revised purpose ', today + 1, today + 2, revised_items);

    select * into strict after_edit from public.requests where id = before_edit.id;
    select * into strict revision from public.request_revisions where request_id = before_edit.id;

    if saved is distinct from jsonb_build_object('id', before_edit.id, 'reference', before_edit.request_no,
        'status', 'pending', 'updatedAt', after_edit.updated_at, 'revision', 1, 'replayed', false)
        or after_edit.updated_at <= before_edit.updated_at
        or after_edit.request_no <> before_edit.request_no or after_edit.created_at <> before_edit.created_at
        or after_edit.requester_id <> student or after_edit.submission_key <> submission_key
        or after_edit.status <> 'pending' or after_edit.subject <> 'Revised subject' or after_edit.purpose <> 'Revised purpose'
        or after_edit.borrow_date <> today + 1 or after_edit.return_date <> today + 2 then
        raise exception 'Revision must update the header in place and advance its version';
    end if;

    if revision.revision_no <> 1 or revision.operation_id <> operation_id or revision.actor_id <> student
        or revision.saved_updated_at <> after_edit.updated_at
        or revision.previous is distinct from jsonb_build_object('subject', 'Original subject', 'purpose', 'Research',
            'borrowDate', to_jsonb(today), 'returnDate', to_jsonb(today + 1), 'items', original_items)
        or revision.revised is distinct from jsonb_build_object('subject', 'Revised subject', 'purpose', 'Revised purpose',
            'borrowDate', to_jsonb(today + 1), 'returnDate', to_jsonb(today + 2), 'items', revised_items) then
        raise exception 'Revision snapshots must record the normalized before and after content';
    end if;

    if (select count(*) from public.request_items where request_id = before_edit.id) <> 2
        or not exists (select 1 from public.request_items where id = retained_line and qty_requested = 200)
        or not exists (select 1 from public.request_items where request_id = before_edit.id and item_id = added
            and item_code = 'TEST-PIPETTE' and item_name = 'Test pipette' and unit = 'pcs' and qty_requested = 100)
        or (select available from public.items where id = beaker.id) <> beaker.available then
        raise exception 'Revision must remove, retain and add the correct lines without reserving stock';
    end if;

    replay := public.revise_booking(before_edit.id, operation_id, before_edit.updated_at,
        'Revised subject', 'Revised purpose', today + 1, today + 2, revised_items);

    if replay is distinct from saved || '{"replayed":true}'::jsonb then
        raise exception 'Replay must return the original revision and saved version';
    end if;

    replay := public.submit_booking(submission_key, ' Original subject ', 'Research', today, today + 1, original_items);

    if (replay->>'id')::uuid is distinct from before_edit.id or (replay->>'replayed')::boolean is distinct from true then
        raise exception 'The original submission must replay after an edit';
    end if;

    begin
        perform public.submit_booking(submission_key, 'Different subject', 'Research', today, today + 1, original_items);
        raise exception 'Expected mismatched submission replay rejection';
    exception when raise_exception then
        if sqlerrm <> 'BOOKING_SUBMISSION_CONFLICT' then raise; end if;
    end;

    perform set_config('request.jwt.claim.sub', other_student::text, true);

    set local role authenticated;

    begin
        perform public.revise_booking(before_edit.id, operation_id, after_edit.updated_at,
            'Revised subject', 'Revised purpose', today + 1, today + 2, revised_items);
        raise exception 'Expected foreign-owner rejection';
    exception when raise_exception then
        if sqlerrm <> 'BOOKING_NOT_FOUND' then raise; end if;
    end;

    if exists (select 1 from public.request_revisions where request_id = before_edit.id) then
        raise exception 'A different student must not see revisions';
    end if;

    perform set_config('request.jwt.claim.sub', student::text, true);

    if not exists (select 1 from public.request_revisions where id = revision.id) then
        raise exception 'The owner must be able to read revisions';
    end if;

    foreach statement in array array[
        'insert into public.request_revisions default values',
        'update public.request_revisions set revision_no = 2',
        'delete from public.request_revisions'
    ] loop
        begin
            execute statement;
            raise exception 'Expected direct revision write to be forbidden';
        exception when insufficient_privilege then null;
        end;
    end loop;

    reset role;

    update public.items set is_active = false where id = flask.id;

    for rejection in select * from (values
        ('BOOKING_EDIT_CONFLICT', operation_id, after_edit.updated_at, today, revised_items),
        ('BOOKING_EDIT_STALE', gen_random_uuid(), before_edit.updated_at, today, revised_items),
        ('BOOKING_DATES_INVALID', gen_random_uuid(), after_edit.updated_at, today - 1, revised_items),
        ('BOOKING_ITEMS_INVALID', gen_random_uuid(), after_edit.updated_at, today, revised_items || revised_items),
        ('BOOKING_STOCK_EXCEEDED', gen_random_uuid(), after_edit.updated_at, today, jsonb_build_array(
            jsonb_build_object('inventoryId', beaker.id, 'quantity', 100),
            jsonb_build_object('inventoryId', added, 'quantity', 200))),
        ('BOOKING_ITEM_UNAVAILABLE', gen_random_uuid(), after_edit.updated_at, today, original_items)
    ) as cases(code, operation, version, borrow_date, items) loop
        begin
            perform public.revise_booking(before_edit.id, rejection.operation, rejection.version,
                'Rejected subject', 'Research', rejection.borrow_date, today + 2, rejection.items);
            raise exception 'Expected %', rejection.code;
        exception when raise_exception then
            if sqlerrm <> rejection.code then raise; end if;
        end;
    end loop;

    if (select r from public.requests r where r.id = before_edit.id) is distinct from after_edit
        or (select count(*) from public.request_revisions where request_id = before_edit.id) <> 1
        or (select jsonb_agg(jsonb_build_object('inventoryId', item_id, 'quantity', qty_requested) order by item_id)
            from public.request_items where request_id = before_edit.id) is distinct from revised_items then
        raise exception 'Replays and rejected revisions must leave the saved header, revision and lines unchanged';
    end if;

    perform set_config('request.jwt.claim.sub', staff::text, true);

    select jsonb_agg(jsonb_build_object('id', id, 'quantity', qty_requested)) into allocations
    from public.request_items where request_id = before_edit.id;

    begin
        perform public.review_booking(before_edit.id, before_edit.updated_at, 'approved', allocations, '', '');
        raise exception 'Expected a pre-edit review version to conflict';
    exception when raise_exception then
        if sqlerrm <> 'BOOKING_CONFLICT' then raise; end if;
    end;

    perform public.review_booking(before_edit.id, after_edit.updated_at, 'approved', allocations, '', '');

    perform set_config('request.jwt.claim.sub', student::text, true);

    begin
        perform public.revise_booking(before_edit.id, gen_random_uuid(), after_edit.updated_at,
            'Revised subject', 'Revised purpose', today + 1, today + 2, revised_items);
        raise exception 'Expected a reviewed request to reject further edits';
    exception when raise_exception then
        if sqlerrm <> 'BOOKING_NOT_EDITABLE' then raise; end if;
    end;

    replay := public.revise_booking(before_edit.id, operation_id, before_edit.updated_at,
        'Revised subject', 'Revised purpose', today + 1, today + 2, revised_items);

    if replay is distinct from saved || '{"replayed":true,"status":"approved"}'::jsonb then
        raise exception 'Replay after review must preserve its saved version and show the current status';
    end if;
end;
$$;

rollback;
