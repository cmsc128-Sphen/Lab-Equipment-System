-- S4-09: physical inspections and auditable condition/usage resolutions.
-- Additive only: no seed records, inferred pickups, email sends or history resets.
begin;

alter table public.lifecycle_operations drop constraint lifecycle_operations_kind_check;
alter table public.lifecycle_operations add constraint lifecycle_operations_kind_check check (
    kind in ('pickup', 'submit_return', 'inspect_return', 'flag_missing', 'resolve_loss',
        'record_chemical_usage', 'correct_chemical_usage')
);

create table public.inventory_operations (
    actor_id uuid not null references public.profiles(id),
    operation_id uuid not null,
    kind text not null check (kind in ('resolve_damage', 'set_rationing')),
    item_id uuid not null references public.items(id),
    payload jsonb not null check (jsonb_typeof(payload) = 'object'),
    result jsonb not null check (jsonb_typeof(result) = 'object'),
    created_at timestamptz not null default now(),
    primary key (actor_id, operation_id)
);
create index inventory_operations_item_idx on public.inventory_operations(item_id);

create table public.damage_incidents (
    id uuid primary key default gen_random_uuid(),
    item_id uuid not null references public.items(id),
    source_return_item_id uuid not null unique references public.return_inspection_items(return_item_id),
    unit text not null,
    qty_damaged bigint not null check (qty_damaged between 1 and 9007199254740991),
    qty_repaired bigint not null default 0 check (qty_repaired >= 0),
    qty_disposed bigint not null default 0 check (qty_disposed >= 0),
    qty_unresolved bigint generated always as (qty_damaged - qty_repaired - qty_disposed) stored,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    check (qty_repaired + qty_disposed <= qty_damaged),
    check (unit <> 'pcs' or (qty_damaged % 100 = 0 and qty_repaired % 100 = 0 and qty_disposed % 100 = 0))
);
create index damage_incidents_item_idx on public.damage_incidents(item_id, created_at, id);

create table public.damage_resolutions (
    id uuid primary key default gen_random_uuid(),
    incident_id uuid not null references public.damage_incidents(id),
    item_id uuid not null references public.items(id),
    action text not null check (action in ('repair', 'dispose')),
    quantity bigint not null check (quantity between 1 and 9007199254740991),
    actor_id uuid not null references public.profiles(id),
    reason text not null check (length(trim(reason)) between 1 and 2000),
    operation_id uuid not null,
    created_at timestamptz not null default now(),
    unique (actor_id, operation_id)
);
create index damage_resolutions_incident_idx on public.damage_resolutions(incident_id);
create index damage_resolutions_item_idx on public.damage_resolutions(item_id);

create table public.missing_incidents (
    id uuid primary key default gen_random_uuid(),
    request_id uuid not null references public.requests(id),
    request_item_id uuid not null references public.request_fulfillments(request_item_id),
    item_id uuid not null references public.items(id),
    unit text not null,
    qty_flagged bigint not null check (qty_flagged between 1 and 9007199254740991),
    qty_found bigint not null default 0 check (qty_found >= 0),
    qty_written_off bigint not null default 0 check (qty_written_off >= 0),
    qty_unresolved bigint generated always as (qty_flagged - qty_found - qty_written_off) stored,
    actor_id uuid not null references public.profiles(id),
    notes text not null check (length(trim(notes)) between 1 and 2000),
    operation_id uuid not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    check (qty_found + qty_written_off <= qty_flagged),
    check (unit <> 'pcs' or (qty_flagged % 100 = 0 and qty_found % 100 = 0 and qty_written_off % 100 = 0))
);
create index missing_incidents_request_idx on public.missing_incidents(request_id);
create index missing_incidents_line_idx on public.missing_incidents(request_item_id, created_at, id);
create index missing_incidents_item_idx on public.missing_incidents(item_id);
create index missing_incidents_actor_idx on public.missing_incidents(actor_id);

create table public.missing_resolutions (
    id uuid primary key default gen_random_uuid(),
    incident_id uuid not null references public.missing_incidents(id),
    outcome text not null check (outcome in ('good', 'damaged', 'loss')),
    quantity bigint not null check (quantity between 1 and 9007199254740991),
    inspection_id uuid references public.return_inspections(id),
    actor_id uuid not null references public.profiles(id),
    reason text not null check (length(trim(reason)) between 1 and 2000),
    operation_id uuid not null,
    created_at timestamptz not null default now(),
    check ((outcome = 'loss') = (inspection_id is null)),
    unique (incident_id, operation_id, outcome)
);
create index missing_resolutions_inspection_idx on public.missing_resolutions(inspection_id);
create index missing_resolutions_actor_idx on public.missing_resolutions(actor_id);

create table public.chemical_usage_records (
    id uuid primary key default gen_random_uuid(),
    request_id uuid not null references public.requests(id),
    request_item_id uuid not null unique references public.request_fulfillments(request_item_id),
    item_id uuid not null references public.items(id),
    unit text not null,
    qty_issued bigint not null check (qty_issued between 1 and 9007199254740991),
    active_revision_id uuid,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create index chemical_usage_request_idx on public.chemical_usage_records(request_id);
create index chemical_usage_item_idx on public.chemical_usage_records(item_id);

create table public.chemical_usage_revisions (
    id uuid primary key default gen_random_uuid(),
    usage_id uuid not null references public.chemical_usage_records(id),
    qty_issued bigint not null check (qty_issued between 1 and 9007199254740991),
    used bigint not null check (used >= 0),
    discarded bigint not null check (discarded >= 0),
    actor_id uuid not null references public.profiles(id),
    reason text not null check (length(reason) <= 2000),
    operation_id uuid not null,
    created_at timestamptz not null default now(),
    check (used + discarded = qty_issued),
    unique (id, usage_id),
    unique (usage_id, operation_id)
);
alter table public.chemical_usage_records add constraint usage_active_revision_fk
    foreign key (active_revision_id, id) references public.chemical_usage_revisions(id, usage_id);
create index chemical_revision_actor_idx on public.chemical_usage_revisions(actor_id);
create index usage_active_revision_idx on public.chemical_usage_records(active_revision_id, id);

create or replace function les_private.lifecycle_lines(p_items jsonb, p_allow_zero boolean, p_conditions boolean default false) returns jsonb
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

    if exists (select 1 from jsonb_array_elements(p_items) a, jsonb_object_keys(a) k
        where k not in ('requestItemId', 'quantity') and (not p_conditions or k <> 'condition')) then
        raise exception 'LIFECYCLE_INVALID';
    end if;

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

-- Helpers are private and receive no client execution grant.
create function les_private.lifecycle_actor(p_admin_only boolean default false) returns public.profiles
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
begin
    if auth.uid() is null or coalesce(les_private.current_app_role(), '') not in ('admin', 'lab_aid') then
        raise exception 'LIFECYCLE_FORBIDDEN';
    end if;

    select * into actor from public.profiles where id = auth.uid() and is_active for share;

    if not found or (p_admin_only and actor.role <> 'admin') then
        raise exception 'LIFECYCLE_FORBIDDEN';
    end if;

    return actor;
end;
$$;

create function les_private.operation_input(p_operation_id uuid, p_expected_updated_at timestamptz, p_notes text) returns void
language plpgsql security invoker set search_path = '' as $$
begin
    if p_operation_id is null or p_expected_updated_at is null or not isfinite(p_expected_updated_at)
        or p_notes is null or length(p_notes) > 2000 then
        raise exception 'LIFECYCLE_INVALID';
    end if;
end;
$$;

create function les_private.operation_receipt(p_kind text, p_operation_id uuid, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
    saved record;
begin
    perform pg_advisory_xact_lock(hashtextextended('les_lifecycle:' || auth.uid()::text || ':' || p_operation_id::text, 0));

    select kind, payload, result into saved from (
        select kind, payload, result from public.lifecycle_operations where actor_id = auth.uid() and operation_id = p_operation_id
        union all
        select kind, payload, result from public.inventory_operations where actor_id = auth.uid() and operation_id = p_operation_id
    ) operations;

    if found then
        if saved.kind <> p_kind or saved.payload is distinct from p_payload then
            raise exception 'LIFECYCLE_OPERATION_CONFLICT';
        end if;

        return saved.result || jsonb_build_object('replayed', true);
    end if;

    return null;
end;
$$;

create function les_private.check_inventory_receipt(p_operation_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
begin
    perform pg_advisory_xact_lock(hashtextextended('les_lifecycle:' || auth.uid()::text || ':' || p_operation_id::text, 0));

    if exists (select 1 from public.inventory_operations where actor_id = auth.uid() and operation_id = p_operation_id) then
        raise exception 'LIFECYCLE_OPERATION_CONFLICT';
    end if;
end;
$$;

create function les_private.operation_lines(p_items jsonb, p_id_key text, p_keys text[]) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
    line jsonb;
    normalized jsonb := '[]'::jsonb;
begin
    if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'LIFECYCLE_INVALID'; end if;

    if jsonb_array_length(p_items) not between 1 and 100 then raise exception 'LIFECYCLE_INVALID'; end if;

    for line in select value from jsonb_array_elements(p_items) loop
        if jsonb_typeof(line) is distinct from 'object' then raise exception 'LIFECYCLE_INVALID'; end if;

        if exists (select 1 from jsonb_object_keys(line) k where not (k = any(p_keys)))
            or coalesce(line->>p_id_key, '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            or (line ? 'notes' and jsonb_typeof(line->'notes') is distinct from 'string')
            or length(coalesce(line->>'notes', '')) > 2000 then
            raise exception 'LIFECYCLE_INVALID';
        end if;

        normalized := normalized || jsonb_build_array((line - p_id_key - 'notes')
            || jsonb_build_object(p_id_key, (line->>p_id_key)::uuid, 'notes', trim(coalesce(line->>'notes', ''))));
    end loop;

    if (select count(distinct value->>p_id_key) from jsonb_array_elements(normalized)) <> jsonb_array_length(normalized) then
        raise exception 'LIFECYCLE_INVALID';
    end if;

    return (select jsonb_agg(value order by value->>p_id_key) from jsonb_array_elements(normalized));
end;
$$;

create function les_private.operation_quantity(p_line jsonb, p_field text, p_unit text, p_zero boolean default true) returns bigint
language plpgsql security invoker set search_path = '' as $$
declare
    amount bigint;
begin
    if jsonb_typeof(p_line->p_field) is distinct from 'number'
        or coalesce(p_line->>p_field, '') !~ '^[0-9]{1,16}$' then raise exception 'LIFECYCLE_INVALID'; end if;

    amount := (p_line->>p_field)::bigint;

    if amount > 9007199254740991 or amount < (case when p_zero then 0 else 1 end)
        or (p_unit = 'pcs' and amount % 100 <> 0) then raise exception 'LIFECYCLE_QUANTITY'; end if;

    return amount;
end;
$$;

create function les_private.complete_booking(p_request_id uuid) returns public.requests
language plpgsql security invoker set search_path = '' as $$
declare
    next_status text;
    booking public.requests%rowtype;
begin
    if exists (select 1 from public.return_requests where request_id = p_request_id and status = 'awaiting_inspection') then
        next_status := 'return_pending';
    elsif exists (select 1 from public.request_fulfillments where request_id = p_request_id and qty_outstanding > 0)
        or exists (select 1 from public.request_fulfillments f join public.request_items ri on ri.id = f.request_item_id
            where f.request_id = p_request_id and ri.item_type = 'chemical' and f.qty_issued > 0
                and not exists (select 1 from public.chemical_usage_records u where u.request_item_id = f.request_item_id and u.active_revision_id is not null)) then
        next_status := 'claimed';
    else
        next_status := 'closed';
    end if;

    update public.requests set status = next_status where id = p_request_id returning * into booking;

    return booking;
end;
$$;

create function les_private.lifecycle_movement(p_item_id uuid, p_request_id uuid, p_operation_id uuid,
    p_type text, p_delta jsonb, p_reason text) returns void
language plpgsql security invoker set search_path = '' as $$
declare
    stock public.items%rowtype;
    actor public.profiles%rowtype;
begin
    select * into stock from public.items where id = p_item_id;

    select * into actor from public.profiles where id = auth.uid();

    insert into public.stock_movements(item_id, item_code, request_id, actor_id, actor_name, type, delta, after_stock, reason, operation_id)
    values(stock.id, stock.code, p_request_id, actor.id, trim(actor.first_name || ' ' || actor.last_name), p_type, p_delta,
        jsonb_build_object('total', stock.total, 'available', stock.available, 'reserved', stock.reserved,
            'checked_out', stock.checked_out, 'unusable', stock.unusable), p_reason, p_operation_id);
end;
$$;

create function les_private.settle_found_flags(p_request_item_id uuid, p_quantity bigint, p_outcome text,
    p_inspection_id uuid, p_operation_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare
    remaining bigint := p_quantity;
    incident public.missing_incidents%rowtype;
    received bigint;
begin
    for incident in select * from public.missing_incidents where request_item_id = p_request_item_id and qty_unresolved > 0
        order by created_at, id for update loop
        exit when remaining = 0;

        received := least(remaining, incident.qty_unresolved);

        update public.missing_incidents set qty_found = qty_found + received where id = incident.id;

        insert into public.missing_resolutions(incident_id, outcome, quantity, inspection_id, actor_id, reason, operation_id)
        values(incident.id, p_outcome, received, p_inspection_id, auth.uid(), 'Physically verified return', p_operation_id);

        remaining := remaining - received;
    end loop;
end;
$$;

create function les_private.inspect_return_request(p_return_id uuid, p_operation_id uuid,
    p_expected_updated_at timestamptz, p_items jsonb, p_notes text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    booking public.requests%rowtype;
    reported public.return_requests%rowtype;
    report_line record;
    stock_line record;
    lines jsonb;
    intent jsonb;
    result jsonb;
    observation jsonb;
    saved_inspection_id uuid := gen_random_uuid();
    good bigint;
    damaged bigint;
    absent bigint;
begin
    actor := les_private.lifecycle_actor();

    perform les_private.operation_input(p_operation_id, p_expected_updated_at, p_notes);

    lines := les_private.operation_lines(p_items, 'returnItemId', array['returnItemId','good','damaged','notReceived','notes']);
    intent := jsonb_build_object('returnId', p_return_id, 'expectedUpdatedAt', p_expected_updated_at, 'items', lines, 'notes', trim(p_notes));
    result := les_private.operation_receipt('inspect_return', p_operation_id, intent);

    if result is not null then return result; end if;

    select r.* into booking from public.requests r join public.return_requests rr on rr.request_id = r.id
    where rr.id = p_return_id for update of r;

    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;

    select * into reported from public.return_requests where id = p_return_id for update;

    if reported.updated_at is distinct from p_expected_updated_at then raise exception 'LIFECYCLE_STALE'; end if;
    if reported.status <> 'awaiting_inspection' or booking.status <> 'return_pending' then raise exception 'LIFECYCLE_STATE'; end if;

    if jsonb_array_length(lines) <> (select count(*) from public.return_request_items where return_request_id = reported.id)
        or exists (select 1 from jsonb_array_elements(lines) a where not exists (
            select 1 from public.return_request_items ri where ri.id = (a->>'returnItemId')::uuid and ri.return_request_id = reported.id)) then
        raise exception 'LIFECYCLE_INVALID';
    end if;

    perform f.request_item_id from public.request_fulfillments f join public.return_request_items ri on ri.request_item_id = f.request_item_id
    where ri.return_request_id = reported.id order by f.request_item_id for update of f;

    perform i.id from public.items i join public.request_items ri on ri.item_id = i.id
    join public.return_request_items rri on rri.request_item_id = ri.id
    where rri.return_request_id = reported.id order by i.id for update of i;

    insert into public.return_inspections(id, return_request_id, inspected_by, notes, operation_id)
    values(saved_inspection_id, reported.id, actor.id, trim(p_notes), p_operation_id);

    for report_line in select ri.*, bi.item_id, f.qty_outstanding from public.return_request_items ri
        join public.request_items bi on bi.id = ri.request_item_id
        join public.request_fulfillments f on f.request_item_id = ri.request_item_id
        where ri.return_request_id = reported.id order by ri.id loop
        select value into observation from jsonb_array_elements(lines) where (value->>'returnItemId')::uuid = report_line.id;

        good := les_private.operation_quantity(observation, 'good', report_line.unit);
        damaged := les_private.operation_quantity(observation, 'damaged', report_line.unit);
        absent := les_private.operation_quantity(observation, 'notReceived', report_line.unit);

        if good + damaged + absent <> report_line.qty_reported or good + damaged > report_line.qty_outstanding then
            raise exception 'LIFECYCLE_QUANTITY';
        end if;

        if damaged + absent > 0 and length(observation->>'notes') = 0 then raise exception 'LIFECYCLE_INVALID'; end if;

        insert into public.return_inspection_items(return_item_id, inspection_id, return_request_id, unit, qty_reported,
            qty_good, qty_damaged, qty_not_received, notes)
        values(report_line.id, saved_inspection_id, reported.id, report_line.unit, report_line.qty_reported,
            good, damaged, absent, observation->>'notes');

        update public.request_fulfillments set qty_returned_good = qty_returned_good + good,
            qty_returned_damaged = qty_returned_damaged + damaged where request_item_id = report_line.request_item_id;

        if damaged > 0 then
            insert into public.damage_incidents(item_id, source_return_item_id, unit, qty_damaged)
            values(report_line.item_id, report_line.id, report_line.unit, damaged);
        end if;

        perform les_private.settle_found_flags(report_line.request_item_id, good, 'good', saved_inspection_id, p_operation_id);
        perform les_private.settle_found_flags(report_line.request_item_id, damaged, 'damaged', saved_inspection_id, p_operation_id);
    end loop;

    -- Aggregate good/damaged deltas: one ledger row per catalog item and operation.
    for stock_line in select bi.item_id, sum(oi.qty_good)::bigint as good, sum(oi.qty_damaged)::bigint as damaged
        from public.return_inspection_items oi join public.return_request_items ri on ri.id = oi.return_item_id
        join public.request_items bi on bi.id = ri.request_item_id
        where oi.inspection_id = saved_inspection_id group by bi.item_id order by bi.item_id loop
        if stock_line.good + stock_line.damaged > 0 then
            update public.items set available = available + stock_line.good, unusable = unusable + stock_line.damaged,
                checked_out = checked_out - stock_line.good - stock_line.damaged where id = stock_line.item_id;

            perform les_private.lifecycle_movement(stock_line.item_id, booking.id, p_operation_id, 'return',
                jsonb_build_object('available', stock_line.good, 'unusable', stock_line.damaged,
                    'checked_out', -stock_line.good - stock_line.damaged), 'Staff-verified physical return');
        end if;
    end loop;

    update public.return_requests set status = 'inspected' where id = reported.id returning * into reported;
    booking := les_private.complete_booking(booking.id);
    result := jsonb_build_object('requestId', booking.id, 'requestReference', booking.request_no,
        'returnId', reported.id, 'returnReference', reported.return_no, 'inspectionId', saved_inspection_id,
        'status', reported.status, 'bookingStatus', booking.status, 'operationId', p_operation_id,
        'updatedAt', booking.updated_at, 'returnUpdatedAt', reported.updated_at, 'replayed', false);

    insert into public.lifecycle_operations(actor_id, operation_id, kind, request_id, payload, result)
    values(actor.id, p_operation_id, 'inspect_return', booking.id, intent, result);

    return result;
end;
$$;

create function les_private.flag_missing_equipment(p_request_id uuid, p_operation_id uuid,
    p_expected_updated_at timestamptz, p_items jsonb, p_notes text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    booking public.requests%rowtype;
    fulfillment record;
    line jsonb;
    lines jsonb;
    intent jsonb;
    result jsonb;
    incidents jsonb := '[]'::jsonb;
    flagged bigint;
    amount bigint;
    incident_id uuid;
begin
    actor := les_private.lifecycle_actor();
    perform les_private.operation_input(p_operation_id, p_expected_updated_at, p_notes);

    lines := les_private.operation_lines(p_items, 'requestItemId', array['requestItemId','quantity','notes']);
    intent := jsonb_build_object('requestId', p_request_id, 'expectedUpdatedAt', p_expected_updated_at, 'items', lines, 'notes', trim(p_notes));
    result := les_private.operation_receipt('flag_missing', p_operation_id, intent);
    if result is not null then return result; end if;

    select * into booking from public.requests where id = p_request_id for update;
    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;
    if booking.updated_at is distinct from p_expected_updated_at then raise exception 'LIFECYCLE_STALE'; end if;
    if booking.status not in ('claimed', 'return_pending') then raise exception 'LIFECYCLE_STATE'; end if;

    -- Lock fulfillment rows consistently before reading/creating missing incidents.
    perform f.request_item_id from public.request_fulfillments f where f.request_id = booking.id order by f.request_item_id for update;

    for line in select value from jsonb_array_elements(lines) loop
        select f.*, ri.item_id into fulfillment from public.request_fulfillments f
        join public.request_items ri on ri.id = f.request_item_id
        where f.request_item_id = (line->>'requestItemId')::uuid and f.request_id = booking.id;
        if not found or not fulfillment.is_returnable then raise exception 'LIFECYCLE_QUANTITY'; end if;

        amount := les_private.operation_quantity(line, 'quantity', fulfillment.unit, false);
        if length(line->>'notes') = 0 then raise exception 'LIFECYCLE_INVALID'; end if;

        select coalesce(sum(qty_unresolved),0) into flagged from public.missing_incidents where request_item_id = fulfillment.request_item_id;
        if amount > fulfillment.qty_outstanding - flagged then raise exception 'LIFECYCLE_QUANTITY'; end if;

        insert into public.missing_incidents(request_id, request_item_id, item_id, unit, qty_flagged, actor_id, notes, operation_id)
        values(booking.id, fulfillment.request_item_id, fulfillment.item_id, fulfillment.unit, amount, actor.id, line->>'notes', p_operation_id)
        returning id into incident_id;

        incidents := incidents || jsonb_build_array(jsonb_build_object('incidentId', incident_id, 'unresolvedQuantity', amount));
    end loop;

    booking := les_private.complete_booking(booking.id);
    result := jsonb_build_object('requestId', booking.id, 'requestReference', booking.request_no, 'bookingStatus', booking.status,
        'operationId', p_operation_id, 'updatedAt', booking.updated_at, 'replayed', false, 'incidents', incidents);

    insert into public.lifecycle_operations(actor_id, operation_id, kind, request_id, payload, result)
    values(actor.id, p_operation_id, 'flag_missing', booking.id, intent, result);
    return result;
end;
$$;

create function les_private.resolve_missing_equipment_loss(p_request_id uuid, p_operation_id uuid,
    p_expected_updated_at timestamptz, p_items jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    booking public.requests%rowtype;
    incident public.missing_incidents%rowtype;
    line jsonb;
    lines jsonb;
    intent jsonb;
    result jsonb;
    amount bigint;
    balance bigint;
    stock_line record;
    outcomes jsonb := '[]'::jsonb;
begin
    actor := les_private.lifecycle_actor(true);
    perform les_private.operation_input(p_operation_id, p_expected_updated_at, p_reason);
    if length(trim(p_reason)) = 0 then raise exception 'LIFECYCLE_INVALID'; end if;

    lines := les_private.operation_lines(p_items, 'missingIncidentId', array['missingIncidentId','quantity']);
    intent := jsonb_build_object('requestId', p_request_id, 'expectedUpdatedAt', p_expected_updated_at, 'items', lines, 'reason', trim(p_reason));
    result := les_private.operation_receipt('resolve_loss', p_operation_id, intent);
    if result is not null then return result; end if;

    select * into booking from public.requests where id = p_request_id for update;
    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;
    if booking.updated_at is distinct from p_expected_updated_at then raise exception 'LIFECYCLE_STALE'; end if;
    if booking.status not in ('claimed', 'return_pending') then raise exception 'LIFECYCLE_STATE'; end if;

    perform f.request_item_id from public.request_fulfillments f where f.request_id = booking.id order by f.request_item_id for update;
    perform i.id from public.items i join public.missing_incidents mi on mi.item_id = i.id
    where mi.request_id = booking.id order by i.id for update of i;

    for line in select value from jsonb_array_elements(lines) loop
        select * into incident from public.missing_incidents where id = (line->>'missingIncidentId')::uuid and request_id = booking.id for update;
        if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;

        amount := les_private.operation_quantity(line, 'quantity', incident.unit, false);
        select qty_outstanding into balance from public.request_fulfillments where request_item_id = incident.request_item_id;

        if amount > incident.qty_unresolved or amount > balance or exists (
            select 1 from public.return_request_items ri join public.return_requests rr on rr.id = ri.return_request_id
            where ri.request_item_id = incident.request_item_id and rr.status = 'awaiting_inspection'
        ) then raise exception 'LIFECYCLE_QUANTITY'; end if;

        update public.missing_incidents set qty_written_off = qty_written_off + amount where id = incident.id;
        update public.request_fulfillments set qty_loss_resolved = qty_loss_resolved + amount where request_item_id = incident.request_item_id;

        insert into public.missing_resolutions(incident_id, outcome, quantity, actor_id, reason, operation_id)
        values(incident.id, 'loss', amount, actor.id, trim(p_reason), p_operation_id);

        outcomes := outcomes || jsonb_build_array(jsonb_build_object('incidentId', incident.id, 'unresolvedQuantity', incident.qty_unresolved - amount));
    end loop;

    for stock_line in select mi.item_id, sum(mr.quantity)::bigint as quantity from public.missing_resolutions mr
        join public.missing_incidents mi on mi.id = mr.incident_id
        where mr.actor_id = actor.id and mr.operation_id = p_operation_id group by mi.item_id order by mi.item_id loop
        update public.items set checked_out = checked_out - stock_line.quantity, total = total - stock_line.quantity where id = stock_line.item_id;
        perform les_private.lifecycle_movement(stock_line.item_id, booking.id, p_operation_id, 'write_off',
            jsonb_build_object('checked_out', -stock_line.quantity, 'total', -stock_line.quantity), trim(p_reason));
    end loop;

    booking := les_private.complete_booking(booking.id);
    result := jsonb_build_object('requestId', booking.id, 'requestReference', booking.request_no, 'bookingStatus', booking.status,
        'operationId', p_operation_id, 'updatedAt', booking.updated_at, 'replayed', false, 'incidents', outcomes);
    insert into public.lifecycle_operations(actor_id, operation_id, kind, request_id, payload, result)
    values(actor.id, p_operation_id, 'resolve_loss', booking.id, intent, result);
    return result;
end;
$$;

create function les_private.resolve_damaged_inventory(p_item_id uuid, p_incident_id uuid, p_operation_id uuid,
    p_expected_updated_at timestamptz, p_expected_item_updated_at timestamptz,
    p_action text, p_quantity bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    incident public.damage_incidents%rowtype;
    stock public.items%rowtype;
    intent jsonb;
    result jsonb;
begin
    actor := les_private.lifecycle_actor();
    perform les_private.operation_input(p_operation_id, p_expected_updated_at, p_reason);
    if p_expected_item_updated_at is null or not isfinite(p_expected_item_updated_at)
        or p_action is null or p_action not in ('repair', 'dispose') or length(trim(p_reason)) = 0 then raise exception 'LIFECYCLE_INVALID'; end if;

    intent := jsonb_build_object('itemId', p_item_id, 'incidentId', p_incident_id, 'expectedUpdatedAt', p_expected_updated_at,
        'expectedItemUpdatedAt', p_expected_item_updated_at, 'action', p_action, 'quantity', p_quantity, 'reason', trim(p_reason));
    result := les_private.operation_receipt('resolve_damage', p_operation_id, intent);
    if result is not null then return result; end if;

    select * into stock from public.items where id = p_item_id for update;
    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;
    select * into incident from public.damage_incidents where id = p_incident_id and item_id = stock.id for update;
    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;
    if stock.updated_at is distinct from p_expected_item_updated_at or incident.updated_at is distinct from p_expected_updated_at then
        raise exception 'LIFECYCLE_STALE';
    end if;

    perform les_private.operation_quantity(jsonb_build_object('quantity', p_quantity), 'quantity', incident.unit, false);
    if p_quantity > incident.qty_unresolved or p_quantity > stock.unusable then raise exception 'LIFECYCLE_QUANTITY'; end if;

    update public.damage_incidents set qty_repaired = qty_repaired + case when p_action = 'repair' then p_quantity else 0 end,
        qty_disposed = qty_disposed + case when p_action = 'dispose' then p_quantity else 0 end
    where id = incident.id returning * into incident;
    update public.items set unusable = unusable - p_quantity,
        available = available + case when p_action = 'repair' then p_quantity else 0 end,
        total = total - case when p_action = 'dispose' then p_quantity else 0 end
    where id = stock.id returning * into stock;

    insert into public.damage_resolutions(incident_id, item_id, action, quantity, actor_id, reason, operation_id)
    values(incident.id, stock.id, p_action, p_quantity, actor.id, trim(p_reason), p_operation_id);

    perform les_private.lifecycle_movement(stock.id, null, p_operation_id, case when p_action = 'repair' then 'adjust' else 'dispose' end,
        jsonb_build_object('unusable', -p_quantity, 'available', case when p_action = 'repair' then p_quantity else 0 end,
            'total', case when p_action = 'dispose' then -p_quantity else 0 end), trim(p_reason));

    result := jsonb_build_object('itemId', stock.id, 'incidentId', incident.id, 'action', p_action, 'quantity', p_quantity,
        'unresolvedQuantity', incident.qty_unresolved, 'operationId', p_operation_id, 'updatedAt', stock.updated_at,
        'incidentUpdatedAt', incident.updated_at, 'replayed', false);
    insert into public.inventory_operations(actor_id, operation_id, kind, item_id, payload, result)
    values(actor.id, p_operation_id, 'resolve_damage', stock.id, intent, result);
    return result;
end;
$$;

create function les_private.record_chemical_usage(p_request_id uuid, p_operation_id uuid,
    p_expected_updated_at timestamptz, p_items jsonb, p_notes text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    booking public.requests%rowtype;
    fulfillment record;
    lines jsonb;
    line jsonb;
    intent jsonb;
    result jsonb;
    outcomes jsonb := '[]'::jsonb;
    usage public.chemical_usage_records%rowtype;
    revision_id uuid;
    consumed bigint;
    discarded bigint;
begin
    actor := les_private.lifecycle_actor();
    perform les_private.operation_input(p_operation_id, p_expected_updated_at, p_notes);
    lines := les_private.operation_lines(p_items, 'requestItemId', array['requestItemId','used','discarded','notes']);
    intent := jsonb_build_object('requestId', p_request_id, 'expectedUpdatedAt', p_expected_updated_at, 'items', lines, 'notes', trim(p_notes));
    result := les_private.operation_receipt('record_chemical_usage', p_operation_id, intent);
    if result is not null then return result; end if;

    select * into booking from public.requests where id = p_request_id for update;
    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;
    if booking.updated_at is distinct from p_expected_updated_at then raise exception 'LIFECYCLE_STALE'; end if;
    if booking.status not in ('claimed', 'return_pending') then raise exception 'LIFECYCLE_STATE'; end if;

    perform f.request_item_id from public.request_fulfillments f where f.request_id = booking.id order by f.request_item_id for update;

    for line in select value from jsonb_array_elements(lines) loop
        select f.*, ri.item_id, ri.item_type into fulfillment from public.request_fulfillments f
        join public.request_items ri on ri.id = f.request_item_id
        where f.request_id = booking.id and f.request_item_id = (line->>'requestItemId')::uuid;
        if not found or fulfillment.item_type <> 'chemical' or fulfillment.qty_issued <= 0 then raise exception 'LIFECYCLE_QUANTITY'; end if;
        if exists (select 1 from public.chemical_usage_records where request_item_id = fulfillment.request_item_id) then raise exception 'LIFECYCLE_STATE'; end if;

        consumed := les_private.operation_quantity(line, 'used', fulfillment.unit);
        discarded := les_private.operation_quantity(line, 'discarded', fulfillment.unit);
        if consumed + discarded <> fulfillment.qty_issued then raise exception 'LIFECYCLE_QUANTITY'; end if;

        insert into public.chemical_usage_records(request_id, request_item_id, item_id, unit, qty_issued)
        values(booking.id, fulfillment.request_item_id, fulfillment.item_id, fulfillment.unit, fulfillment.qty_issued)
        returning * into usage;

        insert into public.chemical_usage_revisions(usage_id, qty_issued, used, discarded, actor_id, reason, operation_id)
        values(usage.id, fulfillment.qty_issued, consumed, discarded, actor.id, line->>'notes', p_operation_id)
        returning id into revision_id;

        update public.chemical_usage_records set active_revision_id = revision_id where id = usage.id returning * into usage;
        outcomes := outcomes || jsonb_build_array(jsonb_build_object('usageId', usage.id, 'revisionId', revision_id,
            'requestItemId', fulfillment.request_item_id, 'used', consumed, 'discarded', discarded, 'usageUpdatedAt', usage.updated_at));
    end loop;

    booking := les_private.complete_booking(booking.id);
    result := jsonb_build_object('requestId', booking.id, 'requestReference', booking.request_no, 'bookingStatus', booking.status,
        'operationId', p_operation_id, 'updatedAt', booking.updated_at, 'replayed', false, 'usages', outcomes);
    insert into public.lifecycle_operations(actor_id, operation_id, kind, request_id, payload, result)
    values(actor.id, p_operation_id, 'record_chemical_usage', booking.id, intent, result);
    return result;
end;
$$;

create function les_private.correct_chemical_usage(p_request_id uuid, p_usage_id uuid, p_operation_id uuid,
    p_expected_updated_at timestamptz, p_used bigint, p_discarded bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    booking public.requests%rowtype;
    usage public.chemical_usage_records%rowtype;
    revision_id uuid;
    intent jsonb;
    result jsonb;
begin
    actor := les_private.lifecycle_actor(true);
    perform les_private.operation_input(p_operation_id, p_expected_updated_at, p_reason);
    if length(trim(p_reason)) = 0 then raise exception 'LIFECYCLE_INVALID'; end if;

    intent := jsonb_build_object('requestId', p_request_id, 'usageId', p_usage_id, 'expectedUpdatedAt', p_expected_updated_at,
        'used', p_used, 'discarded', p_discarded, 'reason', trim(p_reason));
    result := les_private.operation_receipt('correct_chemical_usage', p_operation_id, intent);
    if result is not null then return result; end if;

    select * into booking from public.requests where id = p_request_id for update;
    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;
    select * into usage from public.chemical_usage_records where id = p_usage_id and request_id = booking.id for update;
    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;
    if usage.updated_at is distinct from p_expected_updated_at then raise exception 'LIFECYCLE_STALE'; end if;

    perform les_private.operation_quantity(jsonb_build_object('used', p_used), 'used', usage.unit);
    perform les_private.operation_quantity(jsonb_build_object('discarded', p_discarded), 'discarded', usage.unit);
    if p_used + p_discarded <> usage.qty_issued then raise exception 'LIFECYCLE_QUANTITY'; end if;

    insert into public.chemical_usage_revisions(usage_id, qty_issued, used, discarded, actor_id, reason, operation_id)
    values(usage.id, usage.qty_issued, p_used, p_discarded, actor.id, trim(p_reason), p_operation_id)
    returning id into revision_id;

    update public.chemical_usage_records set active_revision_id = revision_id where id = usage.id returning * into usage;
    booking := les_private.complete_booking(booking.id);
    result := jsonb_build_object('requestId', booking.id, 'requestReference', booking.request_no, 'bookingStatus', booking.status,
        'operationId', p_operation_id, 'updatedAt', booking.updated_at, 'replayed', false, 'usageId', usage.id,
        'revisionId', revision_id, 'used', p_used, 'discarded', p_discarded, 'usageUpdatedAt', usage.updated_at);
    insert into public.lifecycle_operations(actor_id, operation_id, kind, request_id, payload, result)
    values(actor.id, p_operation_id, 'correct_chemical_usage', booking.id, intent, result);
    return result;
end;
$$;

create or replace function les_private.checkout_booking(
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

    perform les_private.check_inventory_receipt(p_operation_id);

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

    if length(trim(p_notes)) = 0 and exists (
        select 1 from public.request_items ri join jsonb_array_elements(lines) a on ri.id = (a->>'requestItemId')::uuid
        where ri.request_id = booking.id and (a->>'quantity')::bigint < ri.qty_approved
    ) then raise exception 'LIFECYCLE_INVALID'; end if;

    booking := les_private.complete_booking(booking.id);

    result := jsonb_build_object('requestId', booking.id, 'reference', booking.request_no, 'status', booking.status,
        'operationId', p_operation_id, 'updatedAt', booking.updated_at, 'replayed', false);

    insert into public.lifecycle_operations (actor_id, operation_id, kind, request_id, payload, result)
    values (actor.id, p_operation_id, 'pickup', booking.id, intent, result);

    return result;
end;
$$;

create or replace function les_private.submit_return_request(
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

    perform les_private.check_inventory_receipt(p_operation_id);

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

alter table public.inventory_operations enable row level security;
revoke all on public.inventory_operations from public, anon, authenticated, service_role;
grant select on public.inventory_operations to authenticated;

alter table public.damage_incidents enable row level security;
revoke all on public.damage_incidents from public, anon, authenticated, service_role;
grant select on public.damage_incidents to authenticated;

alter table public.damage_resolutions enable row level security;
revoke all on public.damage_resolutions from public, anon, authenticated, service_role;
grant select on public.damage_resolutions to authenticated;

alter table public.missing_incidents enable row level security;
revoke all on public.missing_incidents from public, anon, authenticated, service_role;
grant select on public.missing_incidents to authenticated;

alter table public.missing_resolutions enable row level security;
revoke all on public.missing_resolutions from public, anon, authenticated, service_role;
grant select on public.missing_resolutions to authenticated;

alter table public.chemical_usage_records enable row level security;
revoke all on public.chemical_usage_records from public, anon, authenticated, service_role;
grant select on public.chemical_usage_records to authenticated;

alter table public.chemical_usage_revisions enable row level security;
revoke all on public.chemical_usage_revisions from public, anon, authenticated, service_role;
grant select on public.chemical_usage_revisions to authenticated;

create policy inventory_operation_owner on public.inventory_operations for select to authenticated
using (actor_id = (select auth.uid()) and (select les_private.current_app_role()) in ('admin','lab_aid'));
create policy damage_staff_read on public.damage_incidents for select to authenticated
using ((select les_private.current_app_role()) in ('admin','lab_aid'));
create policy damage_resolution_staff_read on public.damage_resolutions for select to authenticated
using ((select les_private.current_app_role()) in ('admin','lab_aid'));
create policy missing_booking_read on public.missing_incidents for select to authenticated
using (exists (select 1 from public.requests r where r.id = request_id));
create policy missing_resolution_booking_read on public.missing_resolutions for select to authenticated
using (exists (select 1 from public.missing_incidents mi where mi.id = incident_id));
create policy chemical_booking_read on public.chemical_usage_records for select to authenticated
using (exists (select 1 from public.requests r where r.id = request_id));
create policy chemical_revision_booking_read on public.chemical_usage_revisions for select to authenticated
using (exists (select 1 from public.chemical_usage_records u where u.id = usage_id));
create trigger inventory_operations_append_only before update or delete on public.inventory_operations
for each row execute function les_private.prevent_ledger_changes();
create trigger damage_resolutions_append_only before update or delete on public.damage_resolutions
for each row execute function les_private.prevent_ledger_changes();
create trigger missing_resolutions_append_only before update or delete on public.missing_resolutions
for each row execute function les_private.prevent_ledger_changes();
create trigger chemical_usage_revisions_append_only before update or delete on public.chemical_usage_revisions
for each row execute function les_private.prevent_ledger_changes();
create trigger damage_incidents_version before update on public.damage_incidents
for each row execute function les_private.lifecycle_request_version();
create trigger missing_incidents_version before update on public.missing_incidents
for each row execute function les_private.lifecycle_request_version();
create trigger chemical_usage_records_version before update on public.chemical_usage_records
for each row execute function les_private.lifecycle_request_version();

create function public.inspect_return_request(p_return_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz, p_items jsonb, p_notes text default '') returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.inspect_return_request(p_return_id, p_operation_id, p_expected_updated_at, p_items, p_notes);
$$;
revoke all on function public.inspect_return_request(uuid,uuid,timestamptz,jsonb,text) from public, anon, authenticated, service_role;
grant execute on function public.inspect_return_request(uuid,uuid,timestamptz,jsonb,text) to authenticated;

create function public.flag_missing_equipment(p_request_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz, p_items jsonb, p_notes text default '') returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.flag_missing_equipment(p_request_id, p_operation_id, p_expected_updated_at, p_items, p_notes);
$$;
revoke all on function public.flag_missing_equipment(uuid,uuid,timestamptz,jsonb,text) from public, anon, authenticated, service_role;
grant execute on function public.flag_missing_equipment(uuid,uuid,timestamptz,jsonb,text) to authenticated;

create function public.resolve_missing_equipment_loss(p_request_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz, p_items jsonb, p_reason text) returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.resolve_missing_equipment_loss(p_request_id, p_operation_id, p_expected_updated_at, p_items, p_reason);
$$;
revoke all on function public.resolve_missing_equipment_loss(uuid,uuid,timestamptz,jsonb,text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_missing_equipment_loss(uuid,uuid,timestamptz,jsonb,text) to authenticated;

create function public.resolve_damaged_inventory(p_item_id uuid, p_incident_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz, p_expected_item_updated_at timestamptz, p_action text, p_quantity bigint, p_reason text) returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.resolve_damaged_inventory(p_item_id, p_incident_id, p_operation_id, p_expected_updated_at, p_expected_item_updated_at, p_action, p_quantity, p_reason);
$$;
revoke all on function public.resolve_damaged_inventory(uuid,uuid,uuid,timestamptz,timestamptz,text,bigint,text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_damaged_inventory(uuid,uuid,uuid,timestamptz,timestamptz,text,bigint,text) to authenticated;

create function public.record_chemical_usage(p_request_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz, p_items jsonb, p_notes text default '') returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.record_chemical_usage(p_request_id, p_operation_id, p_expected_updated_at, p_items, p_notes);
$$;
revoke all on function public.record_chemical_usage(uuid,uuid,timestamptz,jsonb,text) from public, anon, authenticated, service_role;
grant execute on function public.record_chemical_usage(uuid,uuid,timestamptz,jsonb,text) to authenticated;

create function public.correct_chemical_usage(p_request_id uuid, p_usage_id uuid, p_operation_id uuid, p_expected_updated_at timestamptz, p_used bigint, p_discarded bigint, p_reason text) returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.correct_chemical_usage(p_request_id, p_usage_id, p_operation_id, p_expected_updated_at, p_used, p_discarded, p_reason);
$$;
revoke all on function public.correct_chemical_usage(uuid,uuid,uuid,timestamptz,bigint,bigint,text) from public, anon, authenticated, service_role;
grant execute on function public.correct_chemical_usage(uuid,uuid,uuid,timestamptz,bigint,bigint,text) to authenticated;

do $$
declare entry record;
begin
    for entry in select p.oid::regprocedure as signature, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'les_private' and p.proname in ('lifecycle_actor','operation_input','operation_receipt','check_inventory_receipt','operation_lines','operation_quantity','complete_booking','lifecycle_movement','settle_found_flags','inspect_return_request','flag_missing_equipment','resolve_missing_equipment_loss','resolve_damaged_inventory','record_chemical_usage','correct_chemical_usage') loop
        execute format('revoke all on function %s from public, anon, authenticated, service_role', entry.signature);
        if entry.proname in ('inspect_return_request','flag_missing_equipment','resolve_missing_equipment_loss','resolve_damaged_inventory','record_chemical_usage','correct_chemical_usage') then
            execute format('grant execute on function %s to authenticated', entry.signature);
        end if;
    end loop;
end;
$$;
commit;
