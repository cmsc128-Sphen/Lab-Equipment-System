-- Run after the staff duty migration. All fixtures and duty changes roll back.
begin;

do $$
declare
    student_id uuid := gen_random_uuid();
    admin_id uuid := gen_random_uuid();
    aide_id uuid := gen_random_uuid();
    booking_id uuid := gen_random_uuid();
    test_event uuid;
    fanout_event uuid;
    result jsonb;
    rejected boolean;
begin
    insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
    select identity_id, 'duty-test-' || identity_id || '@up.edu.ph', now(),
        jsonb_build_object('id_number', identity_id::text, 'first_name', 'Duty', 'last_name', 'Test')
    from unnest(array[student_id, admin_id, aide_id]) identity_id;

    update public.profiles set role = 'admin' where id = admin_id;
    update public.profiles set role = 'lab_aid' where id = aide_id;

    insert into public.requests (
        id, request_no, requester_id, requester_snapshot, subject, purpose,
        borrow_date, return_date, submission_key
    ) values (
        booking_id, 'TEST-DUTY-' || booking_id, student_id,
        jsonb_build_object('id_number', student_id::text, 'name', 'Duty Student',
            'email', 'duty-test-' || student_id || '@up.edu.ph', 'requester_type', 'undergraduate'),
        'Duty test', 'Rolled-back duty checks', current_date, current_date, gen_random_uuid()
    );

    insert into public.notification_events(event_type, request_id, occurrence_id, audience)
    values ('booking.submitted', booking_id, booking_id, 'staff') returning id into test_event;

    insert into public.notification_deliveries(event_id, audience) values (test_event, 'staff');

    -- Ordinary students cannot invoke a privileged own-account operation.
    perform set_config('request.jwt.claim.sub', student_id::text, true);
    rejected := false;
    set local role authenticated;
    begin
        perform public.set_staff_duty(true);
    exception when others then
        if sqlerrm <> 'DUTY_FORBIDDEN' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Student duty change was allowed'; end if;

    perform set_config('request.jwt.claim.sub', admin_id::text, true);
    set local role authenticated;
    result := public.set_staff_duty(true);
    reset role;

    if result->>'isOnDuty' <> 'true' or (result->>'assignedNotifications')::int < 1
        or not exists (select 1 from public.notification_deliveries where event_id = test_event
            and recipient_profile_id = admin_id and status = 'queued') then
        raise exception 'Admin did not claim the waiting alert';
    end if;
    if (select is_on_duty from public.profiles where id = aide_id) then
        raise exception 'Duty change affected another account';
    end if;

    -- Repeating the same desired value must not duplicate deliveries.
    set local role authenticated;
    result := public.set_staff_duty(true);
    reset role;
    if (result->>'assignedNotifications')::int <> 0 then raise exception 'Repeat duty change duplicated work'; end if;

    perform set_config('request.jwt.claim.sub', aide_id::text, true);
    set local role authenticated;
    result := public.set_staff_duty(true);
    reset role;
    if exists (select 1 from public.notification_deliveries where event_id = test_event
        and recipient_profile_id = aide_id) then raise exception 'Second staff stole assigned alert'; end if;

    -- Releasing the last unsent recipient recreates a waiting alert.
    perform set_config('request.jwt.claim.sub', admin_id::text, true);
    set local role authenticated;
    result := public.set_staff_duty(false);
    reset role;
    if not exists (select 1 from public.notification_deliveries where event_id = test_event
        and recipient_profile_id is null and status = 'queued') then raise exception 'Released alert was lost'; end if;

    -- Exercise cancelled recipient/placeholder reuse across repeated duty cycles.
    for cycle in 1..3 loop
        set local role authenticated;
        perform public.set_staff_duty(true);
        perform public.set_staff_duty(false);
        reset role;
    end loop;

    perform set_config('request.jwt.claim.sub', aide_id::text, true);
    set local role authenticated;
    perform public.set_staff_duty(true);
    reset role;
    if not exists (select 1 from public.notification_deliveries where event_id = test_event
        and recipient_profile_id = aide_id and status = 'queued') then raise exception 'Aide could not claim released alert'; end if;

    -- An in-flight delivery is never released or resent by a duty change.
    update public.notification_deliveries set status = 'sending', attempt_count = 1,
        last_attempt_at = now(), claim_token = gen_random_uuid(), claim_expires_at = now() + interval '1 minute'
    where event_id = test_event and recipient_profile_id = aide_id;
    set local role authenticated;
    perform public.set_staff_duty(false);
    reset role;
    if not exists (select 1 from public.notification_deliveries where event_id = test_event
        and recipient_profile_id = aide_id and status = 'sending') then raise exception 'In-flight delivery was changed'; end if;

    -- Two original recipients require cancelled-row and cancelled-placeholder reuse.
    insert into public.notification_events(event_type, request_id, occurrence_id, audience)
    values ('return.submitted', booking_id, gen_random_uuid(), 'staff') returning id into fanout_event;
    insert into public.notification_deliveries(event_id, audience, recipient_profile_id, recipient_email)
    select fanout_event, 'staff', u.id, u.email from auth.users u where u.id in (admin_id, aide_id);

    perform set_config('request.jwt.claim.sub', admin_id::text, true);
    set local role authenticated;
    perform public.set_staff_duty(false);
    reset role;
    if not exists (select 1 from public.notification_deliveries where event_id = fanout_event
        and recipient_profile_id = admin_id and status = 'cancelled') then raise exception 'Covered recipient not cancelled'; end if;

    perform set_config('request.jwt.claim.sub', aide_id::text, true);
    set local role authenticated;
    perform public.set_staff_duty(false);
    reset role;

    perform set_config('request.jwt.claim.sub', admin_id::text, true);
    for cycle in 1..3 loop
        set local role authenticated;
        perform public.set_staff_duty(true);
        reset role;
        if not exists (select 1 from public.notification_deliveries where event_id = fanout_event
            and recipient_profile_id = admin_id and status = 'queued') then raise exception 'Cancelled recipient not reactivated'; end if;
        set local role authenticated;
        perform public.set_staff_duty(false);
        reset role;
        if not exists (select 1 from public.notification_deliveries where event_id = fanout_event
            and recipient_profile_id is null and status = 'queued') then raise exception 'Cancelled placeholder not reactivated'; end if;
    end loop;

    -- Database guards still apply to direct RPC callers bypassing Express.
    update public.profiles set is_active = false where id = aide_id;
    perform set_config('request.jwt.claim.sub', aide_id::text, true);
    rejected := false;
    set local role authenticated;
    begin
        perform public.set_staff_duty(true);
    exception when others then
        if sqlerrm <> 'DUTY_FORBIDDEN' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Inactive staff changed duty'; end if;

    update auth.users set email_confirmed_at = null where id = admin_id;
    perform set_config('request.jwt.claim.sub', admin_id::text, true);
    rejected := false;
    set local role authenticated;
    begin
        perform public.set_staff_duty(true);
    exception when others then
        if sqlerrm <> 'DUTY_FORBIDDEN' then raise; end if;
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Unverified staff changed duty'; end if;
end;
$$;

rollback;
