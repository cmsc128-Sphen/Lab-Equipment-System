begin;

-- Cancellation scenarios intentionally create more bookings than the normal quota.
update les_private.submission_limits set window_limit = 1000, daily_limit = 1000;

do $$
declare
    student uuid;
    staff uuid;
    other_student uuid := gen_random_uuid();
    beaker uuid;
    flask uuid;
    draft_items jsonb;
    allocations jsonb;
    booking public.requests%rowtype;
    cancelled public.requests%rowtype;
    saved jsonb;
    stock_before jsonb;
    ledger_before bigint;
    scenario text;
    rejection record;
    today date := (now() at time zone 'Asia/Manila')::date;
    expected_kind text;
    expected_reason text;
    expected_actor uuid;
    expected_releases integer;
    movement_reason text;
    cancellation_action text;
begin
    select id into strict student from public.profiles where id_number = 'MOCK-STUDENT-001';
    select id into strict staff from public.profiles where id_number = 'MOCK-ADMIN-001';
    select id into strict beaker from public.items where code = 'TEST-BEAKER';
    select id into strict flask from public.items where code = 'TEST-FLASK';

    insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
    values (other_student, other_student::text || '@up.edu.ph', now(),
        jsonb_build_object('id_number', 'MOCK-STUDENT-CANCEL', 'first_name', 'Test', 'last_name', 'Account'));

    if has_function_privilege('anon', 'public.cancel_booking(uuid,timestamptz,text,text)', 'EXECUTE')
        or has_function_privilege('anon', 'les_private.cancel_booking(uuid,timestamptz,text,text)', 'EXECUTE') then
        raise exception 'Anonymous cancellation execution must be revoked';
    end if;

    perform set_config('request.jwt.claim.sub', '', true);

    begin
        perform public.cancel_booking(null, null, 'cancel', null);
        raise exception 'Expected signed-out cancellation rejection';
    exception when raise_exception then
        if sqlerrm <> 'BOOKING_FORBIDDEN' then raise; end if;
    end;

    draft_items := jsonb_build_array(jsonb_build_object('inventoryId', beaker, 'quantity', 300),
        jsonb_build_object('inventoryId', flask, 'quantity', 200));

    foreach scenario in array array['pending', 'approved', 'ready', 'expire', 'claimed', 'inconsistent'] loop
        perform set_config('request.jwt.claim.sub', student::text, true);

        saved := public.submit_booking(gen_random_uuid(), 'Cancellation test', 'Research', today, today + 1, draft_items);

        select * into strict booking from public.requests where id = (saved->>'id')::uuid;

        if scenario = 'pending' then
            set local role authenticated;

            begin
                update public.requests set cancellation_kind = 'cancelled', cancellation_reason = 'Direct write',
                    cancelled_by = student, cancelled_at = now() where id = booking.id;

                raise exception 'Expected direct cancellation writes to be forbidden';
            exception when insufficient_privilege then null;
            end;

            reset role;
        else
            perform set_config('request.jwt.claim.sub', staff::text, true);

            select jsonb_agg(jsonb_build_object('id', id, 'quantity',
                case when scenario = 'approved' and item_id = flask then 0 else qty_requested - 100 end))
            into allocations from public.request_items where request_id = booking.id;

            perform public.review_booking(booking.id, booking.updated_at, 'approved', allocations, '', '');

            if scenario in ('ready', 'claimed') then
                perform public.review_booking(booking.id,
                    (select updated_at from public.requests where id = booking.id), 'ready', '[]', '', '');
            end if;

            if scenario = 'claimed' then
                update public.requests set status = 'claimed' where id = booking.id;
            elsif scenario = 'inconsistent' then
                -- Break the second locked item so the failed call must roll back the first release too.
                update public.items set available = available + reserved, reserved = 0
                where id = (select item_id from public.request_items where request_id = booking.id order by item_id desc limit 1);
            end if;

            select * into strict booking from public.requests where id = booking.id;
        end if;

        select jsonb_object_agg(id, to_jsonb(i)) into stock_before from public.items i where id in (beaker, flask);

        select count(*) into ledger_before from public.stock_movements where request_id = booking.id;

        for rejection in select * from (values
            ('pending', other_student, 'cancel', null, booking.updated_at, 'BOOKING_NOT_FOUND'),
            ('pending', student, 'expire', null, booking.updated_at, 'BOOKING_FORBIDDEN'),
            ('pending', staff, 'cancel', 'Reason', booking.updated_at, 'BOOKING_NOT_CANCELLABLE'),
            ('pending', staff, 'expire', 'Reason', booking.updated_at, 'BOOKING_NOT_CANCELLABLE'),
            ('pending', student, null, null, booking.updated_at, 'BOOKING_INVALID'),
            ('approved', student, 'cancel', null, booking.updated_at, 'BOOKING_NOT_CANCELLABLE'),
            ('approved', staff, 'cancel', null, booking.updated_at, 'BOOKING_REASON_REQUIRED'),
            ('approved', staff, 'cancel', '  ', booking.updated_at, 'BOOKING_REASON_REQUIRED'),
            ('approved', staff, 'cancel', 'Reason', booking.updated_at - interval '1 second', 'BOOKING_CONFLICT'),
            ('expire', staff, 'expire', 'Reason', booking.updated_at, 'BOOKING_PICKUP_NOT_DUE'),
            ('claimed', staff, 'cancel', 'Reason', booking.updated_at, 'BOOKING_NOT_CANCELLABLE'),
            ('inconsistent', staff, 'cancel', 'Reason', booking.updated_at, 'BOOKING_STOCK_INCONSISTENT')
        ) as cases(booking_case, actor, action, reason, version, code) where booking_case = scenario loop
            perform set_config('request.jwt.claim.sub', rejection.actor::text, true);

            begin
                perform public.cancel_booking(booking.id, rejection.version, rejection.action, rejection.reason);
                raise exception 'Expected cancellation rejection %', rejection.code;
            exception when raise_exception then
                if sqlerrm <> rejection.code then raise; end if;
            end;

            if (select r from public.requests r where id = booking.id) is distinct from booking
                or (select jsonb_object_agg(id, to_jsonb(i)) from public.items i where id in (beaker, flask)) is distinct from stock_before
                or (select count(*) from public.stock_movements where request_id = booking.id) <> ledger_before then
                raise exception 'Rejected % cancellation changed the request, buckets or ledger', rejection.code;
            end if;
        end loop;

        if scenario in ('claimed', 'inconsistent') then
            continue;
        end if;

        if scenario = 'expire' then
            update public.requests set borrow_date = today - 1 where id = booking.id returning * into booking;
        end if;

        cancellation_action := case when scenario = 'expire' then 'expire' else 'cancel' end;
        expected_kind := case when scenario = 'expire' then 'expired' else 'cancelled' end;
        expected_actor := case when scenario = 'pending' then student else staff end;
        expected_reason := case when scenario = 'pending' then null else 'Test cancellation reason' end;
        expected_releases := case scenario when 'pending' then 0 when 'approved' then 1 else 2 end;
        movement_reason := case when scenario = 'expire' then 'Unclaimed booking expired ' else 'Booking cancellation ' end
            || booking.request_no;

        perform set_config('request.jwt.claim.sub', expected_actor::text, true);

        set local role authenticated;

        saved := public.cancel_booking(booking.id, booking.updated_at, cancellation_action,
            '  ' || coalesce(expected_reason, '') || '  ');

        select * into strict cancelled from public.requests where id = booking.id;

        reset role;

        if cancelled.status <> 'cancelled' or cancelled.cancellation_kind is distinct from expected_kind
            or cancelled.cancelled_by is distinct from expected_actor or cancelled.cancelled_at is distinct from now()
            or cancelled.cancellation_reason is distinct from expected_reason or cancelled.updated_at <= booking.updated_at
            or saved is distinct from jsonb_build_object('id', booking.id, 'reference', booking.request_no,
                'status', cancelled.status, 'kind', expected_kind, 'updatedAt', cancelled.updated_at, 'released', expected_releases) then
            raise exception 'Cancellation must save its audit fields and return the new version for %', scenario;
        end if;

        if exists (
            select 1 from public.request_items ri join public.items i on i.id = ri.item_id where ri.request_id = booking.id
            and (ri.qty_approved <> case when scenario = 'pending' or (scenario = 'approved' and i.id = flask)
                    then 0 else ri.qty_requested - 100 end
                or i.available <> (stock_before->i.id::text->>'available')::bigint + ri.qty_approved
                or i.reserved <> (stock_before->i.id::text->>'reserved')::bigint - ri.qty_approved
                or i.total <> (stock_before->i.id::text->>'total')::bigint
                or i.checked_out <> (stock_before->i.id::text->>'checked_out')::bigint
                or i.unusable <> (stock_before->i.id::text->>'unusable')::bigint)
        ) then
            raise exception 'Cancellation changed an allocation or released the wrong buckets for %', scenario;
        end if;

        if (select count(*) from public.stock_movements where request_id = booking.id) <> ledger_before + expected_releases
            or (select count(distinct operation_id) from public.stock_movements where request_id = booking.id and type = 'release')
                <> (case when expected_releases > 0 then 1 else 0 end)
            or exists (
                select 1 from public.request_items ri join public.items i on i.id = ri.item_id
                left join public.stock_movements sm on sm.request_id = ri.request_id and sm.item_id = i.id and sm.type = 'release'
                where ri.request_id = booking.id and (
                    (ri.qty_approved = 0 and sm.id is not null)
                    or (ri.qty_approved > 0 and (sm.id is null or sm.item_code <> i.code
                        or sm.actor_id <> staff or sm.reason <> movement_reason or sm.created_at <> cancelled.cancelled_at
                        or sm.actor_name <> (select first_name || ' ' || last_name from public.profiles where id = staff)
                        or sm.delta <> jsonb_build_object('available', ri.qty_approved, 'reserved', -ri.qty_approved)
                        or sm.after_stock <> jsonb_build_object('total', i.total, 'available', i.available,
                            'reserved', i.reserved, 'checked_out', i.checked_out, 'unusable', i.unusable))))
            ) then
            raise exception 'Cancellation must save one accurate release per allocated line for %', scenario;
        end if;

        select jsonb_object_agg(id, to_jsonb(i)) into stock_before from public.items i where id in (beaker, flask);

        begin
            perform public.cancel_booking(booking.id, booking.updated_at, cancellation_action, expected_reason);
            raise exception 'Expected repeated cancellation to be rejected';
        exception when raise_exception then
            if sqlerrm <> 'BOOKING_NOT_CANCELLABLE' then raise; end if;
        end;

        if (select r from public.requests r where id = booking.id) is distinct from cancelled
            or (select jsonb_object_agg(id, to_jsonb(i)) from public.items i where id in (beaker, flask)) is distinct from stock_before
            or (select count(*) from public.stock_movements where request_id = booking.id) <> ledger_before + expected_releases then
            raise exception 'Repeated cancellation must leave the request, stock and ledger unchanged';
        end if;

        if scenario = 'approved' then
            foreach cancellation_action in array array['approved', 'ready'] loop
                begin
                    perform public.review_booking(booking.id, cancelled.updated_at, cancellation_action, allocations, '', '');
                    raise exception 'Expected review after cancellation to conflict';
                exception when raise_exception then
                    if sqlerrm <> 'BOOKING_CONFLICT' then raise; end if;
                end;
            end loop;

            perform set_config('request.jwt.claim.sub', student::text, true);

            begin
                perform public.revise_booking(booking.id, gen_random_uuid(), cancelled.updated_at,
                    'New subject', 'Research', today, today + 1, draft_items);
                raise exception 'Expected revision after cancellation to be rejected';
            exception when raise_exception then
                if sqlerrm <> 'BOOKING_NOT_EDITABLE' then raise; end if;
            end;
        end if;
    end loop;
end;
$$;

rollback;
