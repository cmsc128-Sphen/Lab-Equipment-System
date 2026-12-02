-- Claim a university identity only after email verification. Never transfer a verified profile.
begin;

-- Freeze Auth/profile writes while capturing legacy identities and replacing the provisioning trigger.
lock table auth.users in share row exclusive mode;
lock table public.profiles in share row exclusive mode;

create table les_private.registration_claims (
    user_id uuid primary key references auth.users(id) on delete cascade,
    id_number text not null check (length(trim(id_number)) between 1 and 50),
    first_name text not null check (length(trim(first_name)) between 1 and 100),
    last_name text not null check (length(trim(last_name)) between 1 and 100),
    state text not null default 'awaiting_verification' check (state in ('awaiting_verification', 'id_conflict', 'complete')),
    legacy_profile boolean not null default false,
    created_at timestamptz not null default now()
);

alter table les_private.registration_claims enable row level security;
revoke all on les_private.registration_claims from public, anon, authenticated, service_role;

-- Preserve legacy profile IDs and references; release only unverified student identity claims.
-- Existing verified and staff profiles are untouched, including inactive/banned accounts.
insert into les_private.registration_claims (user_id, id_number, first_name, last_name, legacy_profile)
select p.id, p.id_number, p.first_name, p.last_name, true
from public.profiles p join auth.users u on u.id = p.id
where u.email_confirmed_at is null and p.role = 'student';

update public.profiles p set id_number = '~pending~' || p.id::text
from les_private.registration_claims c where c.user_id = p.id and c.legacy_profile;

-- Quarantined legacy profiles retain their activation flag, but cannot enter the app until their identity is settled.
-- This keeps later administrator deactivation authoritative; recovery never rewrites activation or role.
create or replace function les_private.current_app_role() returns text
language sql stable security definer set search_path = '' as $$
    select p.role
    from public.profiles p join auth.users u on u.id = p.id
    where p.id = auth.uid() and p.is_active and u.email_confirmed_at is not null
        and not coalesce(u.is_anonymous, false)
        and (u.banned_until is null or u.banned_until <= now())
        and not exists (select 1 from les_private.registration_claims c where c.user_id = p.id and c.state <> 'complete');
$$;

create function les_private.registration_details(p_metadata jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
begin
    if jsonb_typeof(p_metadata->'id_number') is distinct from 'string'
        or jsonb_typeof(p_metadata->'first_name') is distinct from 'string'
        or jsonb_typeof(p_metadata->'last_name') is distinct from 'string'
        or length(trim(p_metadata->>'id_number')) not between 1 and 50
        or length(trim(p_metadata->>'first_name')) not between 1 and 100
        or length(trim(p_metadata->>'last_name')) not between 1 and 100
        or lower(trim(p_metadata->>'id_number')) like '~pending~%' then
        raise exception using errcode = '23514', message = 'Registration requires a valid ID number, first name and last name.';
    end if;

    return jsonb_build_object('id_number', trim(p_metadata->>'id_number'),
        'first_name', trim(p_metadata->>'first_name'), 'last_name', trim(p_metadata->>'last_name'));
end;
$$;

-- Internal helper for the Auth trigger and verified, own-account recovery RPC only.
create function les_private.finish_student_registration(p_user_id uuid, p_id_number text default null) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
    account auth.users%rowtype;
    claim les_private.registration_claims%rowtype;
    existing public.profiles%rowtype;
    assigned uuid;
    desired text;
    conflicting_constraint text;
begin
    select * into account from auth.users where id = p_user_id for share;

    if not found or account.email_confirmed_at is null or coalesce(account.is_anonymous, false)
        or account.email is null or account.email !~* '^[^@[:space:]]+@up[.]edu[.]ph$'
        or (account.banned_until is not null and account.banned_until > now()) then
        raise exception 'REGISTRATION_FORBIDDEN';
    end if;

    select * into claim from les_private.registration_claims where user_id = p_user_id for update;

    if not found then return false; end if;

    if claim.state = 'complete' then return true; end if;

    desired := coalesce(p_id_number, claim.id_number);

    perform les_private.registration_details(jsonb_build_object('id_number', desired,
        'first_name', claim.first_name, 'last_name', claim.last_name));

    select * into existing from public.profiles where id = p_user_id for update;

    -- Never overwrite a profile provisioned or modified by an administrator.
    if found and (not claim.legacy_profile or existing.role <> 'student'
        or existing.id_number <> '~pending~' || p_user_id::text) then
        update les_private.registration_claims set state = 'complete' where user_id = p_user_id;

        return true;
    end if;

    begin
        if existing.id is not null then
            update public.profiles set id_number = desired
            where id = p_user_id returning id into assigned;
        else
            -- A unique ID index arbitrates competing verified claims; browser role metadata is ignored.
            insert into public.profiles (id, id_number, first_name, last_name, role, requester_type, is_active, is_on_duty)
            values (p_user_id, desired, claim.first_name, claim.last_name, 'student', 'undergraduate', true, false)
            on conflict (id_number) do nothing returning id into assigned;
        end if;
    exception when unique_violation then
        get stacked diagnostics conflicting_constraint = constraint_name;

        if conflicting_constraint <> 'profiles_id_number_key' then raise; end if;
    end;

    update les_private.registration_claims set id_number = desired,
        state = case when assigned is null then 'id_conflict' else 'complete' end
    where user_id = p_user_id;

    return assigned is not null;
end;
$$;

create or replace function les_private.create_student_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    details jsonb;
begin
    if tg_table_schema <> 'auth' or tg_table_name <> 'users' or tg_op not in ('INSERT', 'UPDATE') then
        raise exception 'Student profiles must be provisioned through Auth registration.';
    end if;

    if tg_op = 'INSERT' then
        details := les_private.registration_details(new.raw_user_meta_data);

        insert into les_private.registration_claims (user_id, id_number, first_name, last_name)
        values (new.id, details->>'id_number', details->>'first_name', details->>'last_name');
    end if;

    -- An identity conflict must not roll back email verification and strand the user without a recovery session.
    if new.email_confirmed_at is not null and not coalesce(new.is_anonymous, false)
        and new.email ~* '^[^@[:space:]]+@up[.]edu[.]ph$'
        and (new.banned_until is null or new.banned_until <= now()) then
        perform les_private.finish_student_registration(new.id);
    end if;

    return new;
end;
$$;

drop trigger les_create_student_profile on auth.users;
create trigger les_create_student_profile
after insert or update of email_confirmed_at on auth.users
for each row execute function les_private.create_student_profile();

create function les_private.registration_recovery() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    claim les_private.registration_claims%rowtype;
begin
    if auth.uid() is null or not exists (select 1 from auth.users u where u.id = auth.uid()
        and u.email_confirmed_at is not null and not coalesce(u.is_anonymous, false)
        and u.email ~* '^[^@[:space:]]+@up[.]edu[.]ph$'
        and (u.banned_until is null or u.banned_until <= now())) then
        raise exception 'REGISTRATION_FORBIDDEN';
    end if;

    select * into claim from les_private.registration_claims where user_id = auth.uid() and state in ('id_conflict', 'awaiting_verification');

    if not found then return null; end if;

    return jsonb_build_object('status', case when claim.state = 'id_conflict' then 'id_conflict' else 'needs_completion' end, 'idNumber', claim.id_number);
end;
$$;

create function les_private.complete_registration(p_id_number text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if auth.uid() is null or p_id_number is null then raise exception 'REGISTRATION_FORBIDDEN'; end if;

    if not exists (select 1 from les_private.registration_claims where user_id = auth.uid()) then
        raise exception 'REGISTRATION_UNAVAILABLE';
    end if;

    return jsonb_build_object('status', case when les_private.finish_student_registration(auth.uid(), p_id_number)
        then 'complete' else 'id_conflict' end);
end;
$$;

revoke all on function les_private.registration_details(jsonb),
    les_private.finish_student_registration(uuid, text), les_private.create_student_profile(),
    les_private.registration_recovery(), les_private.complete_registration(text)
from public, anon, authenticated, service_role;

grant execute on function les_private.registration_recovery(), les_private.complete_registration(text) to authenticated;

create function public.registration_recovery() returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.registration_recovery();
$$;
create function public.complete_registration(p_id_number text) returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.complete_registration(p_id_number);
$$;
revoke all on function public.registration_recovery(), public.complete_registration(text) from public, anon, authenticated, service_role;
grant execute on function public.registration_recovery(), public.complete_registration(text) to authenticated;

commit;
