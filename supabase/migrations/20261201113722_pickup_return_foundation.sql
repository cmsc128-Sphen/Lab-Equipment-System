begin;

-- Keep original requested/approved snapshots intact. Fulfillment records begin only at pickup.
alter table public.request_items add constraint request_items_id_request_key unique (id, request_id);

create table public.request_fulfillments (
    request_item_id uuid primary key,
    request_id uuid not null references public.requests(id) on delete restrict,
    unit text not null check (unit in ('pcs', 'mL', 'L', 'mg', 'g', 'kg')),
    is_returnable boolean not null,
    qty_allocated bigint not null check (qty_allocated between 0 and 9007199254740991),
    qty_issued bigint not null check (qty_issued between 0 and qty_allocated),
    qty_returned_good bigint not null default 0 check (qty_returned_good >= 0),
    qty_returned_damaged bigint not null default 0 check (qty_returned_damaged >= 0),
    qty_loss_resolved bigint not null default 0 check (qty_loss_resolved >= 0),
    qty_outstanding bigint generated always as (
        case when is_returnable then qty_issued - qty_returned_good - qty_returned_damaged - qty_loss_resolved else 0 end
    ) stored,
    issued_by uuid not null references public.profiles(id) on delete restrict,
    issued_at timestamptz not null default now(),
    operation_id uuid not null,
    foreign key (request_item_id, request_id) references public.request_items(id, request_id) on delete restrict,
    unique (request_item_id, request_id, unit),
    check (qty_returned_good + qty_returned_damaged + qty_loss_resolved <= qty_issued),
    check (is_returnable or qty_returned_good + qty_returned_damaged + qty_loss_resolved = 0),
    check (unit <> 'pcs' or (qty_allocated % 100 = 0 and qty_issued % 100 = 0
        and qty_returned_good % 100 = 0 and qty_returned_damaged % 100 = 0 and qty_loss_resolved % 100 = 0))
);

create sequence public.return_number_seq;

create table public.return_requests (
    id uuid primary key default gen_random_uuid(),
    return_no text not null unique default ('RET-' || nextval('public.return_number_seq')::text),
    request_id uuid not null references public.requests(id) on delete restrict,
    requester_id uuid not null references public.profiles(id) on delete restrict,
    status text not null default 'awaiting_inspection' check (status in ('awaiting_inspection', 'inspected')),
    notes text not null default '' check (length(notes) <= 2000),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (id, request_id)
);

create table public.return_request_items (
    id uuid primary key default gen_random_uuid(),
    return_request_id uuid not null,
    request_id uuid not null,
    request_item_id uuid not null,
    unit text not null,
    quantity_scale smallint not null default 100 check (quantity_scale = 100),
    qty_reported bigint not null check (qty_reported between 1 and 9007199254740991),
    reported_condition text not null default 'unspecified' check (reported_condition in ('unspecified', 'good', 'damaged')),
    foreign key (return_request_id, request_id) references public.return_requests(id, request_id) on delete restrict,
    foreign key (request_item_id, request_id, unit) references public.request_fulfillments(request_item_id, request_id, unit) on delete restrict,
    unique (return_request_id, request_item_id),
    unique (id, return_request_id, qty_reported, unit),
    check (unit <> 'pcs' or qty_reported % 100 = 0)
);

-- Inspection is a separate staff-owned observation, never a student's stock adjustment.
create table public.return_inspections (
    id uuid primary key default gen_random_uuid(),
    return_request_id uuid not null unique references public.return_requests(id) on delete restrict,
    inspected_by uuid not null references public.profiles(id) on delete restrict,
    notes text not null default '' check (length(notes) <= 2000),
    operation_id uuid not null,
    created_at timestamptz not null default now(),
    unique (id, return_request_id)
);

create table public.return_inspection_items (
    return_item_id uuid primary key,
    inspection_id uuid not null,
    return_request_id uuid not null,
    unit text not null,
    qty_reported bigint not null,
    qty_good bigint not null check (qty_good >= 0),
    qty_damaged bigint not null check (qty_damaged >= 0),
    qty_not_received bigint not null check (qty_not_received >= 0),
    notes text not null default '' check (length(notes) <= 2000),
    foreign key (inspection_id, return_request_id) references public.return_inspections(id, return_request_id) on delete restrict,
    foreign key (return_item_id, return_request_id, qty_reported, unit)
        references public.return_request_items(id, return_request_id, qty_reported, unit) on delete restrict,
    check (qty_good + qty_damaged + qty_not_received = qty_reported),
    check (unit <> 'pcs' or (qty_good % 100 = 0 and qty_damaged % 100 = 0 and qty_not_received % 100 = 0))
);

create table public.lifecycle_operations (
    actor_id uuid not null references public.profiles(id) on delete restrict,
    operation_id uuid not null,
    kind text not null check (kind in ('pickup', 'submit_return')),
    request_id uuid not null references public.requests(id) on delete restrict,
    payload jsonb not null check (jsonb_typeof(payload) = 'object'),
    result jsonb not null check (jsonb_typeof(result) = 'object'),
    created_at timestamptz not null default now(),
    primary key (actor_id, operation_id)
);

create index fulfillments_request_idx on public.request_fulfillments(request_id);
create index fulfillments_issuer_idx on public.request_fulfillments(issued_by);
create index returns_request_idx on public.return_requests(request_id, created_at, id);
create index returns_owner_idx on public.return_requests(requester_id, created_at, id);
create index returns_queue_idx on public.return_requests(status, created_at, id);
create index return_lines_fulfillment_idx on public.return_request_items(request_item_id, request_id, unit);
create index inspection_actor_idx on public.return_inspections(inspected_by);
create index inspection_lines_inspection_idx on public.return_inspection_items(inspection_id, return_request_id);
create index lifecycle_operations_request_idx on public.lifecycle_operations(request_id);

alter table public.request_fulfillments enable row level security;
alter table public.return_requests enable row level security;
alter table public.return_request_items enable row level security;
alter table public.return_inspections enable row level security;
alter table public.return_inspection_items enable row level security;
alter table public.lifecycle_operations enable row level security;

revoke all on public.request_fulfillments, public.return_requests, public.return_request_items,
    public.return_inspections, public.return_inspection_items, public.lifecycle_operations from public, anon, authenticated, service_role;

grant select on public.request_fulfillments, public.return_requests, public.return_request_items,
    public.return_inspections, public.return_inspection_items, public.lifecycle_operations to authenticated, service_role;

revoke all on sequence public.return_number_seq from public, anon, authenticated, service_role;

create policy fulfillments_read on public.request_fulfillments for select to authenticated using (
    exists (select 1 from public.requests r where r.id = request_id)
);
create policy returns_read on public.return_requests for select to authenticated using (
    exists (select 1 from public.requests r where r.id = request_id)
);
create policy return_lines_read on public.return_request_items for select to authenticated using (
    exists (select 1 from public.return_requests rr where rr.id = return_request_id)
);
create policy inspections_read on public.return_inspections for select to authenticated using (
    exists (select 1 from public.return_requests rr where rr.id = return_request_id)
);
create policy inspection_lines_read on public.return_inspection_items for select to authenticated using (
    exists (select 1 from public.return_inspections ri where ri.id = inspection_id)
);
create policy lifecycle_operations_read on public.lifecycle_operations for select to authenticated using (
    actor_id = (select auth.uid()) and (select les_private.current_app_role()) is not null
);

create trigger lifecycle_operations_append_only before update or delete on public.lifecycle_operations
for each row execute function les_private.prevent_ledger_changes();
create trigger inspections_append_only before update or delete on public.return_inspections
for each row execute function les_private.prevent_ledger_changes();
create trigger inspection_lines_append_only before update or delete on public.return_inspection_items
for each row execute function les_private.prevent_ledger_changes();

-- Monotonic request versions also invalidate staff decisions and Pending edits within one transaction.
-- The Pending-edit branch uses its own compatible request_updated_at function; keep this name separate.
create function les_private.lifecycle_request_version() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
    new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');

    return new;
end;
$$;
revoke all on function les_private.lifecycle_request_version() from public, anon, authenticated, service_role;
create trigger return_requests_updated before update on public.return_requests
for each row execute function les_private.lifecycle_request_version();
create or replace trigger requests_updated before update on public.requests
for each row execute function les_private.lifecycle_request_version();

-- Normalize line order before comparing operation payloads. JSON quantities are integer hundredths.
create function les_private.lifecycle_lines(p_items jsonb, p_allow_zero boolean, p_conditions boolean default false) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
    normalized jsonb;
begin
    if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'LIFECYCLE_INVALID'; end if;

    if jsonb_array_length(p_items) not between 1 and 100 or exists (
        select 1 from jsonb_array_elements(p_items) a
        where jsonb_typeof(a) is distinct from 'object'
            or coalesce(a->>'requestItemId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            or jsonb_typeof(a->'quantity') is distinct from 'number'
            or coalesce(a->>'quantity', '') !~ '^[0-9]{1,16}$'
            or (p_conditions and coalesce(a->>'condition', 'unspecified') not in ('unspecified', 'good', 'damaged'))
    ) then raise exception 'LIFECYCLE_INVALID'; end if;

    if (select count(distinct (a->>'requestItemId')::uuid) from jsonb_array_elements(p_items) a) <> jsonb_array_length(p_items)
        or exists (select 1 from jsonb_array_elements(p_items) a
            where (a->>'quantity')::bigint > 9007199254740991
                or (a->>'quantity')::bigint < case when p_allow_zero then 0 else 1 end) then
        raise exception 'LIFECYCLE_INVALID';
    end if;

    select jsonb_agg(jsonb_build_object('requestItemId', (a->>'requestItemId')::uuid, 'quantity', (a->>'quantity')::bigint)
        || case when p_conditions then jsonb_build_object('condition', coalesce(a->>'condition', 'unspecified')) else '{}'::jsonb end
        order by (a->>'requestItemId')::uuid)
    into normalized from jsonb_array_elements(p_items) a;

    return normalized;
end;
$$;
revoke all on function les_private.lifecycle_lines(jsonb, boolean, boolean) from public, anon, authenticated, service_role;

create function les_private.checkout_booking(
    p_request_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz, p_items jsonb, p_notes text default ''
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    booking public.requests%rowtype;
    saved public.lifecycle_operations%rowtype;
    lines jsonb;
    intent jsonb;
    result jsonb;
    line record;
    stock public.items%rowtype;
    reusable boolean;
begin
    if auth.uid() is null or coalesce(les_private.current_app_role(), '') not in ('admin', 'lab_aid') then
        raise exception 'LIFECYCLE_FORBIDDEN';
    end if;

    select * into actor from public.profiles where id = auth.uid() and is_active for share;

    if not found or actor.role not in ('admin', 'lab_aid') then raise exception 'LIFECYCLE_FORBIDDEN'; end if;

    if p_operation_id is null or p_expected_updated_at is null or not isfinite(p_expected_updated_at)
        or p_notes is null or length(p_notes) > 2000 then raise exception 'LIFECYCLE_INVALID'; end if;

    lines := les_private.lifecycle_lines(p_items, true);
    intent := jsonb_build_object('requestId', p_request_id, 'expectedUpdatedAt', p_expected_updated_at, 'items', lines, 'notes', trim(p_notes));

    perform pg_advisory_xact_lock(hashtextextended('les_lifecycle:' || actor.id::text || ':' || p_operation_id::text, 0));

    select * into saved from public.lifecycle_operations where actor_id = actor.id and operation_id = p_operation_id;

    if found then
        if saved.kind <> 'pickup' or saved.payload is distinct from intent then raise exception 'LIFECYCLE_OPERATION_CONFLICT'; end if;

        return saved.result || jsonb_build_object('replayed', true);
    end if;

    select * into booking from public.requests where id = p_request_id for update;

    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;

    if booking.updated_at is distinct from p_expected_updated_at then raise exception 'LIFECYCLE_STALE'; end if;

    if booking.status <> 'ready' then raise exception 'LIFECYCLE_STATE'; end if;

    -- Explicitly supply every approved line, including zero for an allocation not physically issued.
    if jsonb_array_length(lines) <> (select count(*) from public.request_items where request_id = booking.id and qty_approved > 0)
        or exists (select 1 from jsonb_array_elements(lines) a where not exists (
            select 1 from public.request_items ri where ri.request_id = booking.id and ri.qty_approved > 0
                and ri.id = (a->>'requestItemId')::uuid))
        or not exists (select 1 from jsonb_array_elements(lines) a where (a->>'quantity')::bigint > 0) then
        raise exception 'LIFECYCLE_INVALID';
    end if;

    perform i.id from public.items i join public.request_items ri on ri.item_id = i.id
    where ri.request_id = booking.id and ri.qty_approved > 0 order by i.id for update of i;

    for line in select ri.*, (a->>'quantity')::bigint as issued
        from public.request_items ri join jsonb_array_elements(lines) a on ri.id = (a->>'requestItemId')::uuid
        where ri.request_id = booking.id order by ri.item_id
    loop
        select * into stock from public.items where id = line.item_id;

        if line.issued > line.qty_approved or stock.reserved < line.qty_approved
            or (line.unit = 'pcs' and line.issued % 100 <> 0) then raise exception 'LIFECYCLE_QUANTITY'; end if;

        reusable := line.item_type = 'equipment' and line.return_policy = 'reusable';

        update public.items set reserved = reserved - line.qty_approved,
            available = available + line.qty_approved - line.issued,
            checked_out = checked_out + case when reusable then line.issued else 0 end,
            total = total - case when reusable then 0 else line.issued end
        where id = stock.id returning * into stock;

        insert into public.request_fulfillments (request_item_id, request_id, unit, is_returnable,
            qty_allocated, qty_issued, issued_by, operation_id)
        values (line.id, booking.id, line.unit, reusable, line.qty_approved, line.issued, actor.id, p_operation_id);

        insert into public.stock_movements (item_id, item_code, request_id, actor_id, actor_name, type,
            delta, after_stock, reason, operation_id)
        values (stock.id, stock.code, booking.id, actor.id, actor.first_name || ' ' || actor.last_name,
            case when line.issued = 0 then 'release' when reusable then 'checkout' else 'consume' end,
            jsonb_build_object('reserved', -line.qty_approved, 'available', line.qty_approved - line.issued,
                'checked_out', case when reusable then line.issued else 0 end, 'total', case when reusable then 0 else -line.issued end),
            jsonb_build_object('total', stock.total, 'available', stock.available, 'reserved', stock.reserved,
                'checked_out', stock.checked_out, 'unusable', stock.unusable),
            coalesce(nullif(trim(p_notes), ''), 'Physical pickup; unissued allocations released'), p_operation_id);
    end loop;

    update public.requests set status = 'claimed' where id = booking.id returning * into booking;

    result := jsonb_build_object('requestId', booking.id, 'reference', booking.request_no, 'status', booking.status,
        'operationId', p_operation_id, 'updatedAt', booking.updated_at, 'replayed', false);

    insert into public.lifecycle_operations (actor_id, operation_id, kind, request_id, payload, result)
    values (actor.id, p_operation_id, 'pickup', booking.id, intent, result);

    return result;
end;
$$;

-- A return producer uses its own occurrence ID, allowing multiple later partial returns of one booking.
create function les_private.enqueue_return_notification(p_return_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare
    returned public.return_requests%rowtype;
    booking public.requests%rowtype;
    event_id uuid;
    snapshot jsonb;
begin
    select * into strict returned from public.return_requests where id = p_return_id;
    select * into strict booking from public.requests where id = returned.request_id;

    select jsonb_agg(jsonb_build_object('requestItemId', ri.request_item_id, 'name', bi.item_name,
        'unit', ri.unit, 'quantityScale', ri.quantity_scale, 'reported', ri.qty_reported,
        'condition', ri.reported_condition) order by ri.request_item_id)
    into snapshot from public.return_request_items ri join public.request_items bi on bi.id = ri.request_item_id
    where ri.return_request_id = returned.id;

    insert into public.notification_events (event_type, request_id, occurrence_id, audience, payload)
    values ('return.submitted', booking.id, returned.id, 'staff', jsonb_build_object(
        'schemaVersion', 1, 'eventType', 'return.submitted', 'actorId', auth.uid(), 'occurredAt', now(),
        'request', jsonb_build_object('id', booking.id, 'reference', booking.request_no),
        'return', jsonb_build_object('id', returned.id, 'reference', returned.return_no, 'notes', returned.notes, 'items', snapshot)))
    on conflict (event_type, occurrence_id) do nothing returning id into event_id;

    if event_id is null then return; end if;

    -- Use the same assignment lock as duty toggles; an unassigned event waits for the next eligible staff member.
    perform pg_advisory_xact_lock(hashtextextended('les_staff_notification_assignment', 0));

    insert into public.notification_deliveries (event_id, audience, recipient_profile_id, recipient_email)
    select event_id, 'staff', p.id, u.email from public.profiles p join auth.users u on u.id = p.id
    where p.role in ('admin', 'lab_aid') and p.is_active and p.is_on_duty
        and u.email_confirmed_at is not null and not coalesce(u.is_anonymous, false)
        and (u.banned_until is null or u.banned_until <= now());

    if not found then
        insert into public.notification_deliveries (event_id, audience) values (event_id, 'staff');
    end if;
end;
$$;

create function les_private.submit_return_request(
    p_request_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz, p_items jsonb, p_notes text default ''
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    booking public.requests%rowtype;
    saved public.lifecycle_operations%rowtype;
    returned public.return_requests%rowtype;
    fulfillment public.request_fulfillments%rowtype;
    lines jsonb;
    intent jsonb;
    result jsonb;
    line jsonb;
    pending bigint;
begin
    if auth.uid() is null or les_private.current_app_role() is distinct from 'student' then
        raise exception 'LIFECYCLE_FORBIDDEN';
    end if;

    select * into actor from public.profiles where id = auth.uid() and is_active for share;

    if not found or actor.role <> 'student' then raise exception 'LIFECYCLE_FORBIDDEN'; end if;

    if p_operation_id is null or p_expected_updated_at is null or not isfinite(p_expected_updated_at)
        or p_notes is null or length(p_notes) > 2000 then raise exception 'LIFECYCLE_INVALID'; end if;

    lines := les_private.lifecycle_lines(p_items, false, true);
    intent := jsonb_build_object('requestId', p_request_id, 'expectedUpdatedAt', p_expected_updated_at, 'items', lines, 'notes', trim(p_notes));

    perform pg_advisory_xact_lock(hashtextextended('les_lifecycle:' || actor.id::text || ':' || p_operation_id::text, 0));

    select * into saved from public.lifecycle_operations where actor_id = actor.id and operation_id = p_operation_id;

    if found then
        if saved.kind <> 'submit_return' or saved.payload is distinct from intent then raise exception 'LIFECYCLE_OPERATION_CONFLICT'; end if;

        return saved.result || jsonb_build_object('replayed', true);
    end if;

    select * into booking from public.requests where id = p_request_id and requester_id = actor.id for update;

    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;

    if booking.updated_at is distinct from p_expected_updated_at then raise exception 'LIFECYCLE_STALE'; end if;

    if booking.status not in ('claimed', 'return_pending') then raise exception 'LIFECYCLE_STATE'; end if;

    for line in select a from jsonb_array_elements(lines) a order by (a->>'requestItemId')::uuid
    loop
        select * into fulfillment from public.request_fulfillments
        where request_item_id = (line->>'requestItemId')::uuid and request_id = booking.id for update;

        if not found or not fulfillment.is_returnable or (fulfillment.unit = 'pcs' and (line->>'quantity')::bigint % 100 <> 0) then
            raise exception 'LIFECYCLE_QUANTITY';
        end if;

        select coalesce(sum(ri.qty_reported), 0) into pending from public.return_request_items ri
        join public.return_requests rr on rr.id = ri.return_request_id
        where ri.request_item_id = fulfillment.request_item_id and rr.status = 'awaiting_inspection';

        if (line->>'quantity')::bigint > fulfillment.qty_outstanding - pending then raise exception 'LIFECYCLE_QUANTITY'; end if;
    end loop;

    insert into public.return_requests (request_id, requester_id, notes)
    values (booking.id, actor.id, trim(p_notes)) returning * into returned;

    insert into public.return_request_items (return_request_id, request_id, request_item_id, unit, qty_reported, reported_condition)
    select returned.id, booking.id, f.request_item_id, f.unit, (a->>'quantity')::bigint, a->>'condition'
    from jsonb_array_elements(lines) a join public.request_fulfillments f on f.request_item_id = (a->>'requestItemId')::uuid;

    update public.requests set status = 'return_pending' where id = booking.id returning * into booking;

    perform les_private.enqueue_return_notification(returned.id);

    result := jsonb_build_object('requestId', booking.id, 'returnId', returned.id, 'reference', returned.return_no,
        'status', returned.status, 'operationId', p_operation_id, 'updatedAt', booking.updated_at,
        'returnUpdatedAt', returned.updated_at, 'replayed', false);

    insert into public.lifecycle_operations (actor_id, operation_id, kind, request_id, payload, result)
    values (actor.id, p_operation_id, 'submit_return', booking.id, intent, result);

    return result;
end;
$$;

revoke all on function les_private.enqueue_return_notification(uuid) from public, anon, authenticated, service_role;
revoke all on function les_private.checkout_booking(uuid, uuid, timestamptz, jsonb, text),
    les_private.submit_return_request(uuid, uuid, timestamptz, jsonb, text) from public, anon, authenticated, service_role;
grant execute on function les_private.checkout_booking(uuid, uuid, timestamptz, jsonb, text),
    les_private.submit_return_request(uuid, uuid, timestamptz, jsonb, text) to authenticated;

create function public.checkout_booking(p_request_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz,
    p_items jsonb, p_notes text default '') returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.checkout_booking(p_request_id, p_operation_id, p_expected_updated_at, p_items, p_notes);
$$;
create function public.submit_return_request(p_request_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz,
    p_items jsonb, p_notes text default '') returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.submit_return_request(p_request_id, p_operation_id, p_expected_updated_at, p_items, p_notes);
$$;
revoke all on function public.checkout_booking(uuid, uuid, timestamptz, jsonb, text),
    public.submit_return_request(uuid, uuid, timestamptz, jsonb, text) from public, anon, authenticated, service_role;
grant execute on function public.checkout_booking(uuid, uuid, timestamptz, jsonb, text),
    public.submit_return_request(uuid, uuid, timestamptz, jsonb, text) to authenticated;

commit;
