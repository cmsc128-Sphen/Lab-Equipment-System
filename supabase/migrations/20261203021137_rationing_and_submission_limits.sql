-- S4-08/S4-09: trusted submission quotas and item rationing. No hosted data reset.
begin;

alter table public.items add column if not exists is_rationed boolean not null default false,
    add column if not exists ration_limit bigint,
    add column if not exists ration_note text not null default '',
    add column if not exists ration_policy_version bigint not null default 0;

do $$
begin
    if exists (
        select 1 from information_schema.columns
        where table_schema='public' and table_name='items' and column_name='rationed'
    ) and exists (
        select 1 from information_schema.columns
        where table_schema='public' and table_name='items' and column_name='ration_explanation'
    ) then
        execute 'update public.items set is_rationed=rationed, ration_limit=case when rationed then ration_limit else null end, ration_note=case when rationed then coalesce(ration_explanation, '''') else '''' end';
    end if;

    if not exists (
        select 1 from pg_constraint
        where conrelid='public.items'::regclass and conname='item_ration_policy_check'
    ) then
        alter table public.items add constraint item_ration_policy_check check (
            length(ration_note) <= 1000 and
            ((not is_rationed and ration_limit is null and ration_note = '') or
                (is_rationed and
                    (ration_limit is null or (ration_limit between 1 and 9007199254740991
                        and (unit <> 'pcs' or ration_limit % 100 = 0)))))
        );
    end if;
end;
$$;

create or replace function les_private.sync_rationing_policy_columns() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
    old_row jsonb := to_jsonb(old);
    new_row jsonb := to_jsonb(new);
    legacy_policy_changed boolean;
    canonical_policy_changed boolean;
begin
    legacy_policy_changed := new_row -> 'rationed' is distinct from old_row -> 'rationed'
        or new_row -> 'ration_explanation' is distinct from old_row -> 'ration_explanation';
    canonical_policy_changed := new.is_rationed is distinct from old.is_rationed
        or new.ration_note is distinct from old.ration_note;

    if legacy_policy_changed and not canonical_policy_changed then
        new.is_rationed := coalesce((new_row ->> 'rationed')::boolean, false);
        new.ration_note := coalesce(new_row ->> 'ration_explanation', '');
    elsif canonical_policy_changed then
        new := jsonb_populate_record(new, jsonb_build_object(
            'rationed', new.is_rationed, 'ration_explanation', new.ration_note));
    end if;

    if (legacy_policy_changed or canonical_policy_changed
        or new.ration_limit is distinct from old.ration_limit)
        and new.ration_policy_version is not distinct from old.ration_policy_version then
        new.ration_policy_version := old.ration_policy_version + 1;
    end if;

    return new;
end;
$$;

do $$
begin
    if exists (
        select 1 from information_schema.columns
        where table_schema='public' and table_name='items' and column_name='rationed'
    ) and exists (
        select 1 from information_schema.columns
        where table_schema='public' and table_name='items' and column_name='ration_explanation'
    ) then
        drop trigger if exists items_sync_rationing_policy_columns on public.items;
        create trigger items_sync_rationing_policy_columns
            before update of is_rationed, ration_note, rationed, ration_explanation, ration_limit
            on public.items for each row
            execute function les_private.sync_rationing_policy_columns();
    end if;
end;
$$;

create table public.inventory_policy_changes (
    id uuid primary key default gen_random_uuid(),
    item_id uuid not null references public.items(id),
    actor_id uuid not null references public.profiles(id),
    operation_id uuid not null,
    before_policy jsonb not null,
    after_policy jsonb not null,
    reason text not null check (length(trim(reason)) between 1 and 2000),
    created_at timestamptz not null default now(),
    unique (actor_id, operation_id)
);
create index inventory_policy_item_idx on public.inventory_policy_changes(item_id, created_at);
alter table public.inventory_policy_changes enable row level security;
revoke all on public.inventory_policy_changes from public, anon, authenticated, service_role;
grant select on public.inventory_policy_changes to authenticated;
create policy policy_staff_read on public.inventory_policy_changes for select to authenticated
using ((select les_private.current_app_role()) in ('admin','lab_aid'));
create trigger inventory_policy_append_only before update or delete on public.inventory_policy_changes
for each row execute function les_private.prevent_ledger_changes();

create table les_private.submission_limits (
    kind text primary key check (kind in ('booking','return')),
    window_seconds integer not null check (window_seconds between 1 and 86400),
    window_limit integer not null check (window_limit between 1 and 10000),
    daily_limit integer not null check (daily_limit between 1 and 100000)
);
insert into les_private.submission_limits(kind, window_seconds, window_limit, daily_limit)
values ('booking',600,5,30), ('return',600,10,100);

create table les_private.submission_allowances (
    actor_id uuid not null references public.profiles(id),
    kind text not null references les_private.submission_limits(kind),
    operation_id uuid not null,
    created_at timestamptz not null default clock_timestamp(),
    primary key (actor_id, kind, operation_id)
);
create index submission_allowance_window_idx on les_private.submission_allowances(actor_id, kind, created_at desc);
alter table les_private.submission_limits enable row level security;
alter table les_private.submission_allowances enable row level security;
revoke all on les_private.submission_limits, les_private.submission_allowances from public, anon, authenticated, service_role;
create trigger submission_allowances_append_only before update or delete on les_private.submission_allowances
for each row execute function les_private.prevent_ledger_changes();

create function les_private.consume_submission_allowance(p_kind text, p_operation_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare
    policy les_private.submission_limits%rowtype;
    checked_at timestamptz := clock_timestamp();
    next_short timestamptz;
    next_daily timestamptz;
    next_allowed timestamptz;
begin
    -- Callers hold this same account/kind lock around the guarded mutation too.
    perform pg_advisory_xact_lock(hashtextextended('les_submission:' || auth.uid()::text || ':' || p_kind, 0));
    if exists (select 1 from les_private.submission_allowances
        where actor_id = auth.uid() and kind = p_kind and operation_id = p_operation_id) then return; end if;

    select * into strict policy from les_private.submission_limits where kind = p_kind for share;

    select created_at + make_interval(secs => policy.window_seconds) into next_short
    from les_private.submission_allowances
    where actor_id = auth.uid() and kind = p_kind and created_at > checked_at - make_interval(secs => policy.window_seconds)
    order by created_at desc offset (policy.window_limit - 1) limit 1;

    select created_at + interval '24 hours' into next_daily from les_private.submission_allowances
    where actor_id = auth.uid() and kind = p_kind and created_at > checked_at - interval '24 hours'
    order by created_at desc offset (policy.daily_limit - 1) limit 1;

    next_allowed := greatest(next_short, next_daily);
    if next_allowed is not null then
        raise exception using message = 'SUBMISSION_RATE_LIMITED', detail = jsonb_build_object(
            'kind', p_kind, 'retryAfterSeconds', greatest(1, ceil(extract(epoch from next_allowed - checked_at))::integer),
            'resetAt', next_allowed)::text;
    end if;

    insert into les_private.submission_allowances(actor_id, kind, operation_id) values(auth.uid(), p_kind, p_operation_id);
end;
$$;

create function les_private.assert_request_rationing(p_request_id uuid, p_approved boolean default false) returns void
language plpgsql security invoker set search_path = '' as $$
begin
    -- Core operations already hold the item locks; checks observe the policy at commit.
    if exists (select 1 from public.request_items ri join public.items i on i.id = ri.item_id
        where ri.request_id = p_request_id and i.is_rationed and i.ration_limit is not null
            and (case when p_approved then ri.qty_approved else ri.qty_requested end) > i.ration_limit) then
        raise exception 'RATION_LIMIT_EXCEEDED';
    end if;
end;
$$;

create function les_private.set_inventory_rationing(p_item_id uuid, p_operation_id uuid,
    p_expected_updated_at timestamptz, p_is_rationed boolean, p_ration_limit bigint, p_ration_note text, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    stock public.items%rowtype;
    intent jsonb;
    result jsonb;
    previous jsonb;
    policy jsonb;
begin
    actor := les_private.lifecycle_actor();
    perform les_private.operation_input(p_operation_id, p_expected_updated_at, p_reason);
    if p_is_rationed is null or p_ration_note is null or length(p_ration_note) > 1000 or length(trim(p_reason)) = 0
        or (not p_is_rationed and (p_ration_limit is not null or trim(p_ration_note) <> ''))
        or (p_is_rationed and length(trim(p_ration_note)) = 0) then raise exception 'LIFECYCLE_INVALID'; end if;

    intent := jsonb_build_object('itemId', p_item_id, 'expectedUpdatedAt', p_expected_updated_at,
        'isRationed', p_is_rationed, 'rationLimit', p_ration_limit, 'rationNote', trim(p_ration_note), 'reason', trim(p_reason));
    result := les_private.operation_receipt('set_rationing', p_operation_id, intent);
    if result is not null then return result; end if;

    select * into stock from public.items where id = p_item_id for update;
    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;
    if stock.updated_at is distinct from p_expected_updated_at then raise exception 'LIFECYCLE_STALE'; end if;
    if p_ration_limit is not null then
        perform les_private.operation_quantity(jsonb_build_object('quantity', p_ration_limit), 'quantity', stock.unit, false);
    end if;

    previous := jsonb_build_object('isRationed', stock.is_rationed, 'rationLimit', stock.ration_limit, 'rationNote', stock.ration_note);
    policy := jsonb_build_object('isRationed', p_is_rationed, 'rationLimit', p_ration_limit, 'rationNote', trim(p_ration_note));
    if previous = policy then raise exception 'LIFECYCLE_STATE'; end if;

    update public.items set is_rationed = p_is_rationed, ration_limit = p_ration_limit,
        ration_note = trim(p_ration_note),
        ration_policy_version = ration_policy_version + 1
    where id = stock.id returning * into stock;
    insert into public.inventory_policy_changes(item_id, actor_id, operation_id, before_policy, after_policy, reason)
    values(stock.id, actor.id, p_operation_id, previous, policy, trim(p_reason));

    result := jsonb_build_object('itemId', stock.id, 'operationId', p_operation_id, 'updatedAt', stock.updated_at,
        'replayed', false, 'policy', policy);
    insert into public.inventory_operations(actor_id, operation_id, kind, item_id, payload, result)
    values(actor.id, p_operation_id, 'set_rationing', stock.id, intent, result);
    return result;
end;
$$;

create function public.set_inventory_rationing(p_item_id uuid, p_operation_id uuid,
    p_expected_updated_at timestamptz, p_is_rationed boolean, p_ration_limit bigint, p_ration_note text, p_reason text) returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.set_inventory_rationing(p_item_id, p_operation_id, p_expected_updated_at,
        p_is_rationed, p_ration_limit, p_ration_note, p_reason);
$$;
revoke all on function public.set_inventory_rationing(uuid,uuid,timestamptz,boolean,bigint,text,text) from public, anon, authenticated, service_role;
grant execute on function public.set_inventory_rationing(uuid,uuid,timestamptz,boolean,bigint,text,text) to authenticated;

alter function les_private.submit_booking(uuid,text,text,date,date,jsonb) rename to submit_booking_core;
revoke all on function les_private.submit_booking_core(uuid,text,text,date,date,jsonb) from public, anon, authenticated, service_role;
create function les_private.submit_booking(p_submission_key uuid, p_subject text, p_purpose text, p_borrow_date date, p_return_date date, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare saved jsonb;
begin

    perform pg_advisory_xact_lock(hashtextextended('les_submission:' || auth.uid()::text || ':booking', 0));
    saved := les_private.submit_booking_core(p_submission_key, p_subject, p_purpose, p_borrow_date, p_return_date, p_items);
    if not (saved->>'replayed')::boolean then
        perform les_private.assert_request_rationing((saved->>'id')::uuid);
        perform les_private.consume_submission_allowance('booking', p_submission_key);
    end if;
    return saved;
end;
$$;
revoke all on function les_private.submit_booking(uuid,text,text,date,date,jsonb) from public, anon, authenticated, service_role;
grant execute on function les_private.submit_booking(uuid,text,text,date,date,jsonb) to authenticated;
create or replace function public.submit_booking(p_submission_key uuid, p_subject text, p_purpose text, p_borrow_date date, p_return_date date, p_items jsonb) returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.submit_booking(p_submission_key, p_subject, p_purpose, p_borrow_date, p_return_date, p_items);
$$;

alter function les_private.submit_return_request(uuid,uuid,timestamptz,jsonb,text) rename to submit_return_request_core;
revoke all on function les_private.submit_return_request_core(uuid,uuid,timestamptz,jsonb,text) from public, anon, authenticated, service_role;
create function les_private.submit_return_request(p_request_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz, p_items jsonb, p_notes text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare saved jsonb;
begin

    perform pg_advisory_xact_lock(hashtextextended('les_submission:' || auth.uid()::text || ':return', 0));
    saved := les_private.submit_return_request_core(p_request_id, p_operation_id, p_expected_updated_at, p_items, p_notes);
    if not (saved->>'replayed')::boolean then
        perform les_private.consume_submission_allowance('return', p_operation_id);
    end if;
    return saved;
end;
$$;
revoke all on function les_private.submit_return_request(uuid,uuid,timestamptz,jsonb,text) from public, anon, authenticated, service_role;
grant execute on function les_private.submit_return_request(uuid,uuid,timestamptz,jsonb,text) to authenticated;
create or replace function public.submit_return_request(p_request_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz, p_items jsonb, p_notes text default '') returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.submit_return_request(p_request_id, p_operation_id, p_expected_updated_at, p_items, p_notes);
$$;

alter function les_private.revise_booking(uuid,uuid,timestamptz,text,text,date,date,jsonb) rename to revise_booking_core;
revoke all on function les_private.revise_booking_core(uuid,uuid,timestamptz,text,text,date,date,jsonb) from public, anon, authenticated, service_role;
create function les_private.revise_booking(p_request_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz, p_subject text, p_purpose text, p_borrow_date date, p_return_date date, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare saved jsonb;
begin

    saved := les_private.revise_booking_core(p_request_id, p_operation_id, p_expected_updated_at, p_subject, p_purpose, p_borrow_date, p_return_date, p_items);
    if not (saved->>'replayed')::boolean then
        perform les_private.assert_request_rationing(p_request_id);
    end if;
    return saved;
end;
$$;
revoke all on function les_private.revise_booking(uuid,uuid,timestamptz,text,text,date,date,jsonb) from public, anon, authenticated, service_role;
grant execute on function les_private.revise_booking(uuid,uuid,timestamptz,text,text,date,date,jsonb) to authenticated;
create or replace function public.revise_booking(p_request_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz, p_subject text, p_purpose text, p_borrow_date date, p_return_date date, p_items jsonb) returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.revise_booking(p_request_id, p_operation_id, p_expected_updated_at, p_subject, p_purpose, p_borrow_date, p_return_date, p_items);
$$;

alter function les_private.review_booking(uuid,timestamptz,text,jsonb,text,text) rename to review_booking_core;
revoke all on function les_private.review_booking_core(uuid,timestamptz,text,jsonb,text,text) from public, anon, authenticated, service_role;
create function les_private.review_booking(p_request_id uuid, p_expected_updated_at timestamptz, p_action text, p_allocations jsonb, p_staff_notes text, p_denial_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare saved jsonb;
begin

    perform les_private.review_booking_core(p_request_id, p_expected_updated_at, p_action, p_allocations, p_staff_notes, p_denial_reason);
    if p_action = 'approved' then
        perform les_private.assert_request_rationing(p_request_id, true);
    end if;
    return;
end;
$$;
revoke all on function les_private.review_booking(uuid,timestamptz,text,jsonb,text,text) from public, anon, authenticated, service_role;
grant execute on function les_private.review_booking(uuid,timestamptz,text,jsonb,text,text) to authenticated;
create or replace function public.review_booking(p_request_id uuid, p_expected_updated_at timestamptz, p_action text, p_allocations jsonb, p_staff_notes text, p_denial_reason text) returns void
language sql security invoker set search_path = '' as $$
    select les_private.review_booking(p_request_id, p_expected_updated_at, p_action, p_allocations, p_staff_notes, p_denial_reason);
$$;

revoke all on function les_private.consume_submission_allowance(text,uuid),
    les_private.assert_request_rationing(uuid,boolean),
    les_private.set_inventory_rationing(uuid,uuid,timestamptz,boolean,bigint,text,text)
    from public, anon, authenticated, service_role;
grant execute on function les_private.set_inventory_rationing(uuid,uuid,timestamptz,boolean,bigint,text,text) to authenticated;
commit;
