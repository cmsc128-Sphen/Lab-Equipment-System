-- Run after the notification migration and UP-email registration migration.
-- All identities, requests and notification rows are temporary and rolled back.
begin;

create function pg_temp.expect_notification_failure(statement text, expected_state text) returns void
language plpgsql as $$
declare
    rejected boolean := false;
begin
    begin
        execute statement;
    exception when others then
        if sqlstate <> expected_state then
            raise;
        end if;

        rejected := true;
    end;

    if not rejected then
        raise exception 'Expected SQLSTATE % for notification constraint check', expected_state;
    end if;
end;
$$;

do $$
declare
    student_id uuid := gen_random_uuid();
    staff_id uuid := gen_random_uuid();
    booking_id uuid := gen_random_uuid();
    occurrence uuid := gen_random_uuid();
    event_id uuid;
    student_event uuid;
    waiting_id uuid;
begin
    -- Auth registration creates profiles; no external signup or email request is made.
    insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
    values
        (student_id, 'notification-student-' || student_id || '@up.edu.ph', now(),
            jsonb_build_object('id_number', student_id::text, 'first_name', 'Notification', 'last_name', 'Student')),
        (staff_id, 'notification-staff-' || staff_id || '@up.edu.ph', now(),
            jsonb_build_object('id_number', staff_id::text, 'first_name', 'Notification', 'last_name', 'Staff'));

    update public.profiles set role = 'admin' where id = staff_id;

    -- Supply a reference explicitly so this test does not consume the booking number sequence.
    insert into public.requests (
        id, request_no, requester_id, requester_snapshot, subject, purpose,
        borrow_date, return_date, submission_key
    ) values (
        booking_id, 'TEST-NOTIFICATION-' || booking_id, student_id,
        jsonb_build_object('id_number', student_id::text, 'name', 'Notification Student',
            'email', 'notification-student-' || student_id || '@up.edu.ph', 'requester_type', 'undergraduate'),
        'Notification test', 'Rolled-back schema checks', current_date, current_date, gen_random_uuid()
    );

    insert into public.notification_events (event_type, request_id, occurrence_id, audience)
    values ('booking.submitted', booking_id, occurrence, 'staff')
    returning id into event_id;

    perform pg_temp.expect_notification_failure(format(
        'insert into public.notification_events(event_type,request_id,occurrence_id,audience)
        values (''booking.submitted'',%L,%L,''staff'')', booking_id, occurrence), '23505');

    perform pg_temp.expect_notification_failure(format(
        'insert into public.notification_events(event_type,request_id,occurrence_id,audience)
        values (''booking.approved'',%L,gen_random_uuid(),''staff'')', booking_id), '23514');

    perform pg_temp.expect_notification_failure(format(
        'insert into public.notification_events(event_type,request_id,occurrence_id,audience)
        values (''booking.unknown'',%L,gen_random_uuid(),''student'')', booking_id), '23514');

    perform pg_temp.expect_notification_failure(format(
        'update public.notification_events set payload = ''{"changed":true}'' where id = %L', event_id), '23514');

    perform pg_temp.expect_notification_failure(format(
        'delete from public.notification_events where id = %L', event_id), '23514');

    -- No-duty alert persists as one unassigned waiting delivery.
    insert into public.notification_deliveries (event_id, audience)
    values (event_id, 'staff') returning id into waiting_id;

    perform pg_temp.expect_notification_failure(format(
        'insert into public.notification_deliveries(event_id,audience) values (%L,''staff'')', event_id), '23505');

    insert into public.notification_events (event_type, request_id, occurrence_id, audience)
    values ('booking.approved', booking_id, gen_random_uuid(), 'student')
    returning id into student_event;

    -- Every agreed event name is accepted with its intended audience.
    insert into public.notification_events (event_type, request_id, occurrence_id, audience)
    values
        ('booking.denied', booking_id, gen_random_uuid(), 'student'),
        ('booking.ready', booking_id, gen_random_uuid(), 'student'),
        ('return.submitted', booking_id, gen_random_uuid(), 'staff');

    perform pg_temp.expect_notification_failure(format(
        'insert into public.notification_deliveries(event_id,audience) values (%L,''student'')', student_event), '23514');

    perform pg_temp.expect_notification_failure(format(
        'insert into public.notification_deliveries(event_id,audience) values (%L,''staff'')', student_event), '23503');

    perform pg_temp.expect_notification_failure(format(
        'update public.notification_deliveries set status=''sending'' where id=%L', waiting_id), '23514');

    -- Future duty claim updates the waiting row, retaining its ID and history.
    update public.notification_deliveries
    set recipient_profile_id = staff_id,
        recipient_email = 'notification-staff-' || staff_id || '@up.edu.ph'
    where id = waiting_id;

    perform pg_temp.expect_notification_failure(format(
        'insert into public.notification_deliveries(event_id,audience,recipient_profile_id,recipient_email)
        values (%L,''staff'',%L,''duplicate@up.edu.ph'')', event_id, staff_id), '23505');

    perform pg_temp.expect_notification_failure(format(
        'update public.notification_deliveries set recipient_email=''not an email'' where id=%L', waiting_id), '23514');

    -- Sending needs an assigned recipient, attempt metadata and an expiring claim.
    update public.notification_deliveries
    set status = 'sending', attempt_count = 1, last_attempt_at = now(),
        claim_token = gen_random_uuid(), claim_expires_at = now() + interval '5 minutes'
    where id = waiting_id;

    perform pg_temp.expect_notification_failure(format(
        'update public.notification_deliveries set status=''accepted'',claim_token=null,claim_expires_at=null
        where id=%L', waiting_id), '23514');

    update public.notification_deliveries
    set status = 'accepted', claim_token = null, claim_expires_at = null,
        provider_message_id = 'test-' || waiting_id, accepted_at = now()
    where id = waiting_id;

    update public.notification_deliveries
    set status = 'delivered', delivered_at = now()
    where id = waiting_id;

    -- Save only fixture identifiers in transaction-local settings for policy tests.
    perform set_config('les_test.student_id', student_id::text, true);
    perform set_config('les_test.staff_id', staff_id::text, true);
    perform set_config('les_test.event_id', event_id::text, true);

    if has_table_privilege('anon', 'public.notification_events', 'select')
        or has_table_privilege('anon', 'public.notification_deliveries', 'select')
        or has_table_privilege('authenticated', 'public.notification_events', 'insert')
        or has_table_privilege('authenticated', 'public.notification_deliveries', 'update')
        or has_table_privilege('service_role', 'public.notification_deliveries', 'delete') then
        raise exception 'Unexpected notification privileges';
    end if;
end;
$$;

set local role authenticated;

select set_config('request.jwt.claim.sub', current_setting('les_test.student_id'), true);

do $$
begin
    if exists (select 1 from public.notification_events)
        or exists (select 1 from public.notification_deliveries) then
        raise exception 'Student can read staff notification metadata';
    end if;

    begin
        update public.notification_deliveries set status = 'cancelled';
        raise exception 'Authenticated account can write deliveries';
    exception when insufficient_privilege then
        null;
    end;
end;
$$;

select set_config('request.jwt.claim.sub', current_setting('les_test.staff_id'), true);

do $$
begin
    if not exists (select 1 from public.notification_events where id = current_setting('les_test.event_id')::uuid)
        or not exists (select 1 from public.notification_deliveries where event_id = current_setting('les_test.event_id')::uuid) then
        raise exception 'Verified active staff cannot read notification state';
    end if;
end;
$$;

reset role;

-- Inactive staff lose read access even though their role name still says admin.
update public.profiles set is_active = false where id = current_setting('les_test.staff_id')::uuid;

set local role authenticated;

do $$
begin
    if exists (select 1 from public.notification_events)
        or exists (select 1 from public.notification_deliveries) then
        raise exception 'Inactive staff can read notification metadata';
    end if;
end;
$$;

reset role;

rollback;

select 'Notification constraints and access checks passed; fixtures rolled back.' as result;
