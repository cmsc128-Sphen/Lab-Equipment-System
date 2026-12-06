-- Database-only checks. No SMTP calls. All fixtures and queue changes roll back.
begin;

do $$
declare
    student_id uuid := gen_random_uuid();
    staff_id uuid := gen_random_uuid();
    booking_id uuid := gen_random_uuid();
    event_id uuid;
    delivery_id uuid;
    claimed jsonb;
    result boolean;
    rejected boolean := false;
begin
    -- Isolate due work without sending or permanently changing any existing alert.
    update public.notification_deliveries set next_attempt_at = now() + interval '1 day'
    where status in ('queued', 'failed');

    insert into auth.users(id, email, email_confirmed_at, raw_user_meta_data)
    select identity_id, 'gmail-test-' || identity_id || '@up.edu.ph', now(),
        jsonb_build_object('id_number', identity_id::text, 'first_name', 'Gmail', 'last_name', 'Test')
    from unnest(array[student_id, staff_id]) identity_id;

    update public.profiles set role = 'admin', is_on_duty = false where id = staff_id;

    insert into public.requests(id, request_no, requester_id, requester_snapshot, subject, purpose,
        borrow_date, return_date, submission_key)
    values(booking_id, 'TEST-GMAIL-' || booking_id, student_id,
        jsonb_build_object('id_number', student_id::text, 'name', 'Gmail Test',
            'email', 'gmail-test-' || student_id || '@up.edu.ph', 'requester_type', 'undergraduate'),
        'Gmail test', 'Rollback', current_date, current_date, gen_random_uuid());

    insert into public.notification_events(event_type, request_id, occurrence_id, audience, payload)
    values('booking.submitted', booking_id, booking_id, 'staff', '{"schemaVersion":1}')
    returning id into event_id;

    insert into public.notification_deliveries(event_id, audience, recipient_profile_id, recipient_email, provider)
    values(event_id, 'staff', staff_id, 'gmail-test-' || staff_id || '@up.edu.ph', 'brevo')
    returning id into delivery_id;

    -- Staff sessions cannot invoke service-only worker operations.
    perform set_config('request.jwt.claim.sub', staff_id::text, true);
    set local role authenticated;
    begin
        perform public.claim_notification();
    exception when insufficient_privilege then
        rejected := true;
    end;
    reset role;
    if not rejected then raise exception 'Staff could claim deliveries'; end if;

    set local role service_role;
    claimed := public.claim_notification();
    reset role;
    if claimed is not null then raise exception 'Off-duty staff received a claim'; end if;

    update public.profiles set is_on_duty = true where id = staff_id;
    set local role service_role;
    claimed := public.claim_notification();
    reset role;
    if (claimed->>'id')::uuid <> delivery_id or (claimed->>'attemptCount')::int <> 1
        or claimed->>'claimToken' is null then raise exception 'Delivery was not claimed'; end if;

    -- A second poll cannot claim in-flight work; a stale token cannot acknowledge it.
    set local role service_role;
    if public.claim_notification() is not null then raise exception 'Delivery claimed twice'; end if;
    result := public.finish_notification(delivery_id, gen_random_uuid(), 'accepted', '<fake>');
    reset role;
    if result then raise exception 'Wrong token acknowledged a delivery'; end if;

    set local role service_role;
    result := public.finish_notification(delivery_id, (claimed->>'claimToken')::uuid, 'failed', null, 'SMTP_TEMPORARY_REJECTION');
    reset role;
    if not result then raise exception 'Valid retry was not recorded'; end if;
    if not exists(select 1 from public.notification_deliveries where id = delivery_id
        and status = 'failed' and next_attempt_at > now() and provider = 'gmail') then raise exception 'Retry not scheduled'; end if;

    update public.notification_deliveries set next_attempt_at = now() where id = delivery_id;
    set local role service_role;
    claimed := public.claim_notification();
    result := public.finish_notification(delivery_id, (claimed->>'claimToken')::uuid, 'accepted', '<test-gmail-accepted>');
    reset role;
    if not result or not exists(select 1 from public.notification_deliveries where id = delivery_id
        and status = 'accepted' and accepted_at is not null and delivered_at is null) then raise exception 'Acceptance not saved'; end if;

    -- A crashed send is uncertain rather than automatically requeued.
    update public.notification_deliveries set status = 'sending', accepted_at = null, provider_message_id = null,
        claim_token = gen_random_uuid(), last_attempt_at = now() - interval '5 minutes',
        claim_expires_at = now() - interval '1 minute' where id = delivery_id;
    set local role service_role;
    if public.claim_notification() is not null then raise exception 'Expired send was resent'; end if;
    reset role;
    if not exists(select 1 from public.notification_deliveries where id = delivery_id
        and status = 'uncertain' and claim_token is null) then raise exception 'Expired claim was not held'; end if;

    -- Verified student owners can receive decisions without a staff duty requirement.
    insert into public.notification_events(event_type, request_id, occurrence_id, audience)
    values('booking.approved', booking_id, booking_id, 'student') returning id into event_id;
    insert into public.notification_deliveries(event_id, audience, recipient_profile_id, recipient_email)
    values(event_id, 'student', student_id, 'old@example.invalid') returning id into delivery_id;
    set local role service_role;
    claimed := public.claim_notification();
    reset role;
    if (claimed->>'id')::uuid <> delivery_id or claimed->>'recipientEmail' <> 'gmail-test-' || student_id || '@up.edu.ph'
        then raise exception 'Student owner/current email not resolved'; end if;

    -- A fresh poll/process may retry explicit failures, but cannot exceed five total attempts.
    for attempt in 1..5 loop
        if (claimed->>'attemptCount')::int <> attempt then raise exception 'Retry count was reset'; end if;

        set local role service_role;
        result := public.finish_notification(delivery_id,(claimed->>'claimToken')::uuid,'failed',null,'SMTP_TEMPORARY_REJECTION');
        reset role;
        if not result then raise exception 'Retry result was not durably saved'; end if;

        update public.notification_deliveries set next_attempt_at=now() where id=delivery_id;
        set local role service_role;
        claimed := public.claim_notification();
        reset role;

        if attempt=5 and claimed is not null then raise exception 'Delivery exceeded its retry ceiling'; end if;
        if attempt<5 and (claimed is null or (claimed->>'id')::uuid <> delivery_id) then
            raise exception 'Eligible explicit failure was not recoverable by a later poll';
        end if;
    end loop;
end;
$$;

rollback;

select 'Gmail claims, eligibility, retries and token checks passed; fixtures rolled back.' as result;
