begin;

do $$
declare
    legitimate uuid := gen_random_uuid();
    pending uuid := '90000000-0000-4000-8000-000000000001';
    disabled uuid := '90000000-0000-4000-8000-000000000002';
    pending_before public.profiles%rowtype;
begin
    select * into strict pending_before from public.profiles where id=pending;

    if pending_before.id_number <> '~pending~' || pending::text or not pending_before.is_active then
        raise exception 'Legacy unverified profile lost its activation flag or temporary identity';
    end if;

    if not exists (select 1 from public.requests where id='90000000-0000-4000-8000-000000000005' and requester_id=pending)
        or (select id_number from public.profiles where id='90000000-0000-4000-8000-000000000003') <> 'LEGACY-VERIFIED-ID'
        or (select role from public.profiles where id='90000000-0000-4000-8000-000000000004') <> 'admin'
        or (select id_number from public.profiles where id='90000000-0000-4000-8000-000000000004') <> 'LEGACY-STAFF-ID' then
        raise exception 'Migration damaged history, verified identity or staff provisioning';
    end if;

    -- An abandoned legacy claim cannot block a fresh verified account.
    insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
    values(legitimate,legitimate::text || '@up.edu.ph',now(),
        '{"id_number":"LEGACY-PENDING-ID","first_name":"Verified","last_name":"Student"}');

    if (select id from public.profiles where id_number='LEGACY-PENDING-ID') <> legitimate then
        raise exception 'Legacy signup still blocked the final ID';
    end if;

    update auth.users set email_confirmed_at=now() where id=pending;

    perform set_config('request.jwt.claim.sub',pending::text,true);

    set local role authenticated;

    if public.registration_recovery()->>'status' <> 'id_conflict' or les_private.current_app_role() is not null then raise exception 'Legacy collision cannot be recovered'; end if;

    if public.complete_registration('CORRECTED-LEGACY-ID')->>'status' <> 'complete' then raise exception 'Legacy correction failed'; end if;

    reset role;

    if (select id_number from public.profiles where id=pending) <> 'CORRECTED-LEGACY-ID'
        or not (select is_active from public.profiles where id=pending)
        or (select created_at from public.profiles where id=pending) <> pending_before.created_at then
        raise exception 'Legacy recovery changed the profile identity or failed to restore its permitted activation';
    end if;

    -- Deactivation after the migration is authoritative too; recovery must not restore a stale activation snapshot.
    update public.profiles set is_active=false where id='90000000-0000-4000-8000-000000000006';
    update auth.users set email_confirmed_at=now() where id='90000000-0000-4000-8000-000000000006';

    if (select is_active from public.profiles where id='90000000-0000-4000-8000-000000000006') then
        raise exception 'Recovery overwrote a later administrator deactivation';
    end if;

    -- A previously disabled legacy account is never reactivated by email verification or recovery.
    update auth.users set email_confirmed_at=now() where id=disabled;

    if (select id_number from public.profiles where id=disabled) <> 'LEGACY-DISABLED-ID'
        or (select is_active from public.profiles where id=disabled) then raise exception 'Disabled legacy account was activated'; end if;
end;
$$;

rollback;
