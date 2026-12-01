-- Run after both notification migrations. No network calls; all fixtures are rolled back.
begin;

-- Inject a delivery failure to prove booking/stock/outbox writes roll back together.
create function pg_temp.reject_notification_delivery() returns trigger
language plpgsql as $$
begin
    if current_setting('les_test.reject_delivery', true) = 'yes' then
        raise exception 'TEST_DELIVERY_FAILURE';
    end if;

    return new;
end;
$$;

create trigger notification_delivery_test_failure before insert on public.notification_deliveries
for each row execute function pg_temp.reject_notification_delivery();

do $$
declare
    student_id uuid := gen_random_uuid();
    staff_id uuid := gen_random_uuid();
    aide_id uuid := gen_random_uuid();
    item_id uuid := gen_random_uuid();
    category_id text := 'notification-hooks-' || gen_random_uuid();
    submission_key uuid := gen_random_uuid();
    other_key uuid := gen_random_uuid();
    failed_key uuid := gen_random_uuid();
    booking_id uuid;
    denied_id uuid;
    line_id uuid;
    submitted_event_id uuid;
    saved_version timestamptz;
    result jsonb;
    input_items jsonb;
    payload_before jsonb;
    stock_before bigint;
    ledger_before integer;
    delivery_total integer;
begin
    insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
    values
        (student_id, 'hook-student-' || student_id || '@up.edu.ph', now(),
            jsonb_build_object('id_number', student_id::text, 'first_name', 'Hook', 'last_name', 'Student')),
        (staff_id, 'hook-staff-' || staff_id || '@up.edu.ph', now(),
            jsonb_build_object('id_number', staff_id::text, 'first_name', 'Hook', 'last_name', 'Admin')),
        (aide_id, 'hook-aide-' || aide_id || '@up.edu.ph', now(),
            jsonb_build_object('id_number', aide_id::text, 'first_name', 'Hook', 'last_name', 'Aide'));

    -- Temporarily remove existing duty eligibility for a deterministic no-staff case.
    update public.profiles set is_on_duty = false where is_on_duty;

    update public.profiles set role = 'admin' where id = staff_id;

    update public.profiles set role = 'lab_aid' where id = aide_id;

    insert into public.categories (id, name, type)
    values (category_id, 'Notification hook equipment', 'equipment');

    insert into public.items (id, code, name, type, category_id, unit, return_policy, total, available)
    values (item_id, 'HOOK-' || upper(item_id::text), 'Hook beaker', 'equipment', category_id, 'pcs', 'reusable', 1000, 1000);

    input_items := jsonb_build_array(jsonb_build_object('inventoryId', item_id, 'quantity', 200));

    perform set_config('request.jwt.claim.sub', student_id::text, true);

    -- Invoke the public RPC as an ordinary authenticated user, not a service client.
    set local role authenticated;

    result := public.submit_booking(submission_key, 'Chem 16', 'Hook test', current_date + 2, current_date + 3, input_items);

    reset role;

    booking_id := (result->>'id')::uuid;

    select id, payload into submitted_event_id, payload_before
    from public.notification_events
    where request_id = booking_id and event_type = 'booking.submitted';

    if submitted_event_id is null or payload_before #>> '{request,status}' <> 'pending'
        or (payload_before #>> '{request,items,0,requested}')::integer <> 200 then
        raise exception 'New submission did not queue its complete scaled snapshot';
    end if;

    if not exists (select 1 from public.notification_deliveries
        where event_id = submitted_event_id and recipient_profile_id is null and status = 'queued') then
        raise exception 'No-staff delivery was not retained';
    end if;

    -- On-duty changes do not make a retry broadcast a second notification.
    update public.profiles set is_on_duty = true where id in (staff_id, aide_id);

    set local role authenticated;

    result := public.submit_booking(submission_key, 'Chem 16', 'Hook test', current_date + 2, current_date + 3, input_items);

    reset role;

    if not (result->>'replayed')::boolean
        or (select count(*) from public.notification_events where request_id = booking_id) <> 1
        or (select count(*) from public.notification_deliveries d join public.notification_events e on e.id = d.event_id where e.request_id = booking_id) <> 1 then
        raise exception 'Submission replay duplicated an event or delivery';
    end if;

    -- A genuinely new booking alerts both eligible on-duty staff, not its student owner.
    set local role authenticated;

    result := public.submit_booking(other_key, 'Chem 16', 'Denied test', current_date + 2, current_date + 3, input_items);

    reset role;

    denied_id := (result->>'id')::uuid;

    select count(*) into delivery_total
    from public.notification_deliveries d
    join public.notification_events e on e.id = d.event_id
    where e.request_id = denied_id and d.recipient_profile_id in (staff_id, aide_id);

    if delivery_total <> 2 or exists (
        select 1 from public.notification_deliveries d join public.notification_events e on e.id = d.event_id
        where e.request_id = denied_id and (d.recipient_profile_id is null or d.recipient_profile_id = student_id)
    ) then
        raise exception 'On-duty recipient selection is incorrect';
    end if;

    select updated_at into saved_version from public.requests where id = booking_id;

    select id into line_id from public.request_items where request_id = booking_id;

    select available into stock_before from public.items where id = item_id;

    select count(*) into ledger_before from public.stock_movements m where m.item_id = (input_items->0->>'inventoryId')::uuid;

    perform set_config('request.jwt.claim.sub', staff_id::text, true);

    -- Force outbox failure after the review operation has attempted its stock changes.
    perform set_config('les_test.reject_delivery', 'yes', true);

    begin
        set local role authenticated;

        perform public.review_booking(booking_id, saved_version, 'approved',
            jsonb_build_array(jsonb_build_object('id', line_id, 'quantity', 100)), 'Partial allocation', '');

        raise exception 'Approval unexpectedly succeeded while delivery creation failed';
    exception when others then
        if sqlerrm <> 'TEST_DELIVERY_FAILURE' then
            raise;
        end if;
    end;

    reset role;

    perform set_config('les_test.reject_delivery', 'no', true);

    if (select status from public.requests where id = booking_id) <> 'pending'
        or (select available from public.items where id = item_id) <> stock_before
        or (select count(*) from public.stock_movements m where m.item_id = (input_items->0->>'inventoryId')::uuid) <> ledger_before
        or exists (select 1 from public.notification_events where request_id = booking_id and event_type = 'booking.approved') then
        raise exception 'Failed notification left partial booking, stock or outbox changes';
    end if;

    set local role authenticated;

    perform public.review_booking(booking_id, saved_version, 'approved',
        jsonb_build_array(jsonb_build_object('id', line_id, 'quantity', 100)), 'Partial allocation', '');

    reset role;

    if not exists (
        select 1 from public.notification_events e join public.notification_deliveries d on d.event_id = e.id
        where e.request_id = booking_id and e.event_type = 'booking.approved'
            and d.recipient_profile_id = student_id
            and d.recipient_email = 'hook-student-' || student_id || '@up.edu.ph'
            and (e.payload #>> '{request,items,0,approved}')::integer = 100
    ) then
        raise exception 'Approval did not queue the saved allocation to its verified owner';
    end if;

    -- A repeated decision must be rejected without a second notification/reservation.
    begin
        set local role authenticated;

        perform public.review_booking(booking_id, saved_version, 'approved',
            jsonb_build_array(jsonb_build_object('id', line_id, 'quantity', 100)), '', '');

        raise exception 'Repeated approval was accepted';
    exception when others then
        if sqlerrm <> 'BOOKING_CONFLICT' then
            raise;
        end if;
    end;

    reset role;

    select updated_at into saved_version from public.requests where id = booking_id;

    set local role authenticated;

    -- A queue failure must not leave a Ready transition without its email event.
    perform set_config('les_test.reject_delivery', 'yes', true);

    begin
        perform public.review_booking(booking_id, saved_version, 'ready', '[]'::jsonb, '', '');

        raise exception 'Ready unexpectedly succeeded during outbox failure';
    exception when others then
        if sqlerrm <> 'TEST_DELIVERY_FAILURE' then raise; end if;
    end;

    reset role;

    perform set_config('les_test.reject_delivery', 'no', true);

    if (select status from public.requests where id = booking_id) <> 'approved'
        or exists (select 1 from public.notification_events where request_id = booking_id and event_type = 'booking.ready') then
        raise exception 'Failed Ready notification did not roll back the transition';
    end if;

    set local role authenticated;

    perform public.review_booking(booking_id, saved_version, 'ready', '[]'::jsonb, '', '');

    reset role;

    if (select count(*) from public.notification_events where request_id = booking_id) <> 3
        or (select available from public.items where id = item_id) <> stock_before - 100
        or (select payload from public.notification_events where id = submitted_event_id) is distinct from payload_before then
        raise exception 'Ready duplicated stock or changed the immutable submission snapshot';
    end if;

    -- Even a caller with the latest version cannot mark an already-Ready booking again.
    select updated_at into saved_version from public.requests where id = booking_id;

    begin
        set local role authenticated;

        perform public.review_booking(booking_id, saved_version, 'ready', '[]'::jsonb, '', '');

        raise exception 'Repeated readiness was accepted';
    exception when others then
        if sqlerrm <> 'BOOKING_CONFLICT' then raise; end if;
    end;

    reset role;

    if (select count(*) from public.notification_events where request_id = booking_id and event_type = 'booking.ready') <> 1
        or (select available from public.items where id = item_id) <> stock_before - 100 then
        raise exception 'Repeated readiness duplicated an event or reservation';
    end if;

    select updated_at into saved_version from public.requests where id = denied_id;

    set local role authenticated;

    perform public.review_booking(denied_id, saved_version, 'denied', '[]'::jsonb, '', 'Unavailable for this request');

    reset role;

    if not exists (select 1 from public.notification_events
        where request_id = denied_id and event_type = 'booking.denied'
            and payload #>> '{request,denialReason}' = 'Unavailable for this request') then
        raise exception 'Denied event has no saved reason';
    end if;

    -- Failure while queuing a new submission must roll back its header and lines too.
    perform set_config('request.jwt.claim.sub', student_id::text, true);

    perform set_config('les_test.reject_delivery', 'yes', true);

    begin
        set local role authenticated;

        perform public.submit_booking(failed_key, 'Chem 16', 'Must roll back', current_date + 2, current_date + 3, input_items);

        raise exception 'Submission unexpectedly succeeded during outbox failure';
    exception when others then
        if sqlerrm <> 'TEST_DELIVERY_FAILURE' then
            raise;
        end if;
    end;

    reset role;

    perform set_config('les_test.reject_delivery', 'no', true);

    if exists (select 1 from public.requests r where r.requester_id = student_id and r.submission_key = failed_key) then
        raise exception 'Failed notification left a saved submission';
    end if;

    if has_function_privilege('authenticated', 'les_private.enqueue_booking_notification(uuid,text)', 'execute')
        or has_function_privilege('anon', 'les_private.enqueue_booking_notification(uuid,text)', 'execute') then
        raise exception 'Notification producer is callable by an ordinary client';
    end if;
end;
$$;

rollback;

select 'Booking notification hooks passed; all booking, stock and outbox fixtures rolled back.' as result;
