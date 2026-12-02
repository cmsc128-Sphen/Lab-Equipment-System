-- Cancelled or expired bookings must not keep sending their review, approval or pickup emails.
begin;

do $$
declare
    student uuid;
    staff uuid;
    beaker uuid;
    saved jsonb;
    booking public.requests%rowtype;
    allocations jsonb;
    submitted_delivery uuid;
    approved_delivery uuid;
    ready_delivery uuid;
    claimed jsonb;
    today date := (now() at time zone 'Asia/Manila')::date;
begin
    select id into strict student from public.profiles where id_number = 'MOCK-STUDENT-001';
    select id into strict staff from public.profiles where id_number = 'MOCK-ADMIN-001';
    select id into strict beaker from public.items where code = 'TEST-BEAKER';

    -- Owner cancellation of a Pending booking cancels the waiting staff alert.
    perform set_config('request.jwt.claim.sub', student::text, true);

    saved := public.submit_booking(gen_random_uuid(), 'Alert test', 'Research', today, today + 1,
        jsonb_build_array(jsonb_build_object('inventoryId', beaker, 'quantity', 100)));

    select * into strict booking from public.requests where id = (saved->>'id')::uuid;

    select d.id into strict submitted_delivery from public.notification_deliveries d
    join public.notification_events e on e.id = d.event_id
    where e.request_id = booking.id and e.event_type = 'booking.submitted';

    perform public.cancel_booking(booking.id, booking.updated_at, 'cancel', '');

    if (select status from public.notification_deliveries where id = submitted_delivery) <> 'cancelled'
        or (select last_error_code from public.notification_deliveries where id = submitted_delivery)
            is distinct from 'BOOKING_CANCELLED' then
        raise exception 'Owner cancellation must cancel the unsent staff alert';
    end if;

    -- Staff cancellation of a Ready booking: queued and failed emails stop, an accepted one stays.
    perform set_config('request.jwt.claim.sub', student::text, true);

    saved := public.submit_booking(gen_random_uuid(), 'Alert test', 'Research', today, today + 1,
        jsonb_build_array(jsonb_build_object('inventoryId', beaker, 'quantity', 100)));

    select * into strict booking from public.requests where id = (saved->>'id')::uuid;

    perform set_config('request.jwt.claim.sub', staff::text, true);

    select jsonb_agg(jsonb_build_object('id', id, 'quantity', qty_requested)) into allocations
    from public.request_items where request_id = booking.id;

    perform public.review_booking(booking.id, booking.updated_at, 'approved', allocations, '', '');

    perform public.review_booking(booking.id,
        (select updated_at from public.requests where id = booking.id), 'ready', '[]', '', '');

    select d.id into strict approved_delivery from public.notification_deliveries d
    join public.notification_events e on e.id = d.event_id
    where e.request_id = booking.id and e.event_type = 'booking.approved';

    select d.id into strict ready_delivery from public.notification_deliveries d
    join public.notification_events e on e.id = d.event_id
    where e.request_id = booking.id and e.event_type = 'booking.ready';

    update public.notification_deliveries set status = 'accepted', attempt_count = 1,
        last_attempt_at = now(), provider_message_id = 'test-' || gen_random_uuid(), accepted_at = now()
    where id = approved_delivery;

    update public.notification_deliveries set status = 'failed', attempt_count = 1,
        last_attempt_at = now(), next_attempt_at = now() - interval '1 minute', last_error_code = 'TEST_FAILURE'
    where id = ready_delivery;

    perform public.cancel_booking(booking.id,
        (select updated_at from public.requests where id = booking.id), 'cancel', 'Equipment withdrawn');

    if (select status from public.notification_deliveries where id = ready_delivery) <> 'cancelled' then
        raise exception 'Staff cancellation must cancel the retryable Ready email';
    end if;

    if (select status from public.notification_deliveries where id = approved_delivery) <> 'accepted' then
        raise exception 'An accepted email must not be rewritten by cancellation';
    end if;

    -- A send that was in flight during cancellation and later failed is never claimed again.
    update public.notification_deliveries set status = 'failed', last_error_code = 'TEST_FAILURE',
        next_attempt_at = now() - interval '1 minute'
    where id = ready_delivery;

    perform set_config('request.jwt.claim.sub', '', true);

    claimed := public.claim_notification();

    if claimed is not null and (claimed->>'id')::uuid = ready_delivery then
        raise exception 'The worker must not claim an email for a cancelled booking';
    end if;
end;
$$;

rollback;
