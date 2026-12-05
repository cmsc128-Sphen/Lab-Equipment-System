-- Verify identity claims, recovery, domain restrictions and client permissions. No emails; rollback all fixtures.
begin;

do $$
declare
    abandoned uuid := gen_random_uuid();
    legitimate uuid := gen_random_uuid();
    another uuid := gen_random_uuid();
    temporarily_banned uuid := gen_random_uuid();
    invalid_email text;
    details jsonb := '{"id_number":"TEST-REGISTRATION-ROLLBACK","first_name":" Sample ","last_name":" Student ","role":"admin","is_active":false,"is_on_duty":true}';
    completed public.profiles%rowtype;
    recovered jsonb;
    statement text;
begin
    foreach invalid_email in array array['registration-test@gmail.com', 'registration-test@upv.edu.ph',
        'registration-test@students.up.edu.ph', 'registration-test@up.edu.ph.evil.test',
        'registration test@up.edu.ph', 'registration@test@up.edu.ph', null] loop
        begin
            insert into auth.users (id, email, raw_user_meta_data) values (gen_random_uuid(), invalid_email, details);
            raise exception 'Invalid registration domain accepted';
        exception when check_violation then
            if sqlerrm <> 'Registration requires an @up.edu.ph email address.' then raise; end if;
        end;
    end loop;

    -- Unverified signups may have competing requested IDs, but neither has claimed a final profile.
    insert into auth.users (id, email, raw_user_meta_data) values
        (abandoned, 'abandoned-' || abandoned || '@up.edu.ph', details),
        (legitimate, 'legitimate-' || legitimate || '@UP.EDU.PH', details);

    if exists (select 1 from public.profiles where id in (abandoned, legitimate)) then
        raise exception 'An unverified signup claimed a final identity';
    end if;

    perform set_config('request.jwt.claim.sub', abandoned::text, true);

    set local role authenticated;

    if les_private.current_app_role() is not null then raise exception 'Unverified signup gained app access'; end if;

    begin
        perform public.complete_registration('UNVERIFIED-CLAIM');
        raise exception 'Unverified user completed a registration';
    exception when raise_exception then
        if sqlerrm <> 'REGISTRATION_FORBIDDEN' then raise; end if;
    end;

    reset role;

    -- The rightful student can claim the ID while the abandoned account remains unverified.
    update auth.users set email_confirmed_at = now() where id = legitimate;

    select * into strict completed from public.profiles where id = legitimate;

    if completed.id_number <> 'TEST-REGISTRATION-ROLLBACK' or completed.role <> 'student'
        or not completed.is_active or completed.is_on_duty
        or completed.first_name <> 'Sample' or completed.last_name <> 'Student' then
        raise exception 'Verified signup did not provision a normalized student identity';
    end if;

    -- A second verification succeeds but cannot seize or transfer the already verified ID.
    update auth.users set email_confirmed_at = now() where id = abandoned;

    if (select email_confirmed_at from auth.users where id = abandoned) is null
        or exists (select 1 from public.profiles where id = abandoned)
        or (select id from public.profiles where id_number = completed.id_number) <> legitimate then
        raise exception 'Conflicting confirmation was blocked or transferred a verified identity';
    end if;

    perform set_config('request.jwt.claim.sub', abandoned::text, true);

    set local role authenticated;

    recovered := public.registration_recovery();

    if recovered->>'status' <> 'id_conflict' or recovered->>'idNumber' <> completed.id_number
        or les_private.current_app_role() is not null then raise exception 'Missing own-account recovery state'; end if;

    if public.complete_registration(completed.id_number)->>'status' <> 'id_conflict' then
        raise exception 'Recovery overwrote another verified account';
    end if;

    if public.complete_registration('RECOVERED-ID')->>'status' <> 'complete' then
        raise exception 'Verified account could not correct its own pending ID';
    end if;

    -- Repeating a completed operation is harmless and cannot subsequently change the verified identity.
    perform public.complete_registration('DIFFERENT-ID-AFTER-COMPLETION');

    if (select id_number from public.profiles where id = abandoned) <> 'RECOVERED-ID'
        or (select role from public.profiles where id = abandoned) <> 'student'
        or public.registration_recovery() is not null then raise exception 'Completed identity could be reassigned'; end if;

    if (select count(*) from public.profiles) <> 1 then raise exception 'Student profile ownership policy failed'; end if;

    foreach statement in array array[
        'select * from les_private.registration_claims',
        'update public.profiles set role = ''admin'' where id = auth.uid()',
        'update les_private.registration_claims set state = ''complete''',
        'select les_private.finish_student_registration(auth.uid(), ''PRIVATE-BYPASS'')'
    ] loop
        begin
            execute statement;
            raise exception 'Client accessed a privileged registration path';
        exception when insufficient_privilege then null;
        end;
    end loop;

    reset role;

    -- Subsequent email-confirmation or metadata updates cannot regrant a role or rewrite an identity.
    update public.profiles set role = 'lab_aid', is_active = false where id = legitimate;
    update auth.users set raw_user_meta_data = '{"id_number":"TAMPERED","role":"admin"}', email_confirmed_at = now()
    where id = legitimate;

    if (select role from public.profiles where id = legitimate) <> 'lab_aid'
        or (select is_active from public.profiles where id = legitimate)
        or (select id_number from public.profiles where id = legitimate) <> completed.id_number then
        raise exception 'Confirmation overwrote a managed profile';
    end if;

    -- Auth metadata changes before confirmation cannot replace the captured signup identity or grant roles.
    insert into auth.users (id, email, raw_user_meta_data)
    values (another, 'another-' || another || '@up.edu.ph', details || '{"id_number":"SNAPSHOT-ID"}');
    update auth.users set raw_user_meta_data = details || '{"id_number":"TAMPERED","role":"admin"}' where id = another;
    update auth.users set email_confirmed_at = now() where id = another;

    if (select id_number from public.profiles where id = another) <> 'SNAPSHOT-ID' then
        raise exception 'User metadata replaced captured registration details';
    end if;

    -- Confirmation during a temporary ban does not grant an identity; an eligible account can finish after the ban clears.
    insert into auth.users(id,email,raw_user_meta_data) values(temporarily_banned,temporarily_banned::text || '@up.edu.ph',
        details || '{"id_number":"AFTER-BAN-ID"}');
    update auth.users set banned_until=now()+interval '1 day', email_confirmed_at=now() where id=temporarily_banned;

    if exists(select 1 from public.profiles where id=temporarily_banned) then raise exception 'Banned account was provisioned'; end if;

    update auth.users set banned_until=null where id=temporarily_banned;

    perform set_config('request.jwt.claim.sub',temporarily_banned::text,true);

    set local role authenticated;

    if public.registration_recovery()->>'status' <> 'needs_completion'
        or public.complete_registration('AFTER-BAN-ID')->>'status' <> 'complete' then
        raise exception 'Eligible verified account could not finish a previously deferred registration';
    end if;

    reset role;

    foreach statement in array array[
        'insert into auth.users(id,email,raw_user_meta_data) values(gen_random_uuid(),''missing@up.edu.ph'',''{}'')',
        'insert into auth.users(id,email,raw_user_meta_data) values(gen_random_uuid(),''blank@up.edu.ph'',''{"id_number":" ","first_name":"A","last_name":"B"}'')',
        'insert into auth.users(id,email,raw_user_meta_data) values(gen_random_uuid(),''reserved@up.edu.ph'',''{"id_number":"~pending~reserved","first_name":"A","last_name":"B"}'')'
    ] loop
        begin
            execute statement;
            raise exception 'Invalid registration details accepted';
        exception when check_violation then null;
        end;
    end loop;

    begin
        update auth.users set email = 'another@gmail.com' where id = another;
        raise exception 'Non-UP email change accepted';
    exception when check_violation then null;
    end;

    perform set_config('request.jwt.claim.sub', '', true);

    begin
        perform public.registration_recovery();
        raise exception 'Signed-out recovery accepted';
    exception when raise_exception then
        if sqlerrm <> 'REGISTRATION_FORBIDDEN' then raise; end if;
    end;

    if has_function_privilege('anon', 'public.complete_registration(text)', 'EXECUTE')
        or has_function_privilege('anon', 'public.registration_recovery()', 'EXECUTE') then
        raise exception 'Anonymous registration recovery execution is granted';
    end if;
end;
$$;

rollback;
