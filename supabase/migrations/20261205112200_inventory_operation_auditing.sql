-- Management audit events supplement existing source ledgers; no stock is reset.
begin;

create table public.inventory_audit_events (
    id uuid primary key default gen_random_uuid(),
    item_id uuid not null references public.items(id),
    item_code text not null,
    actor_id uuid not null references public.profiles(id),
    actor_name text not null,
    action text not null check (action in ('created','details_edited','stock_added','stock_removed',
        'stock_changed','rationing_changed','repaired','disposed','retired','reactivated')),
    operation_id uuid not null,
    source text not null,
    source_id uuid not null,
    unit text not null,
    quantity_scale integer not null check (quantity_scale = 100),
    before_state jsonb not null check (jsonb_typeof(before_state) = 'object'),
    after_state jsonb not null check (jsonb_typeof(after_state) = 'object'),
    details jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
    reason text,
    created_at timestamptz not null,
    unique(source, source_id)
);

create index inventory_audit_item_time_idx on public.inventory_audit_events(item_id,created_at desc,id desc);

alter table public.inventory_audit_events enable row level security;

revoke all on public.inventory_audit_events from public,anon,authenticated,service_role;

grant select on public.inventory_audit_events to authenticated;

create policy inventory_audit_staff_read on public.inventory_audit_events for select to authenticated
using ((select les_private.current_app_role()) in ('admin','lab_aid'));

create trigger inventory_audit_append_only before update or delete on public.inventory_audit_events
for each row execute function les_private.prevent_ledger_changes();

-- Called only by trusted commands/triggers, never by a client-supplied audit request.
create function les_private.append_inventory_audit(p_item_id uuid,p_actor_id uuid,p_actor_name text,
    p_action text,p_operation_id uuid,p_source text,p_source_id uuid,p_before jsonb,p_after jsonb,
    p_details jsonb,p_reason text,p_created_at timestamptz) returns void
language sql security definer set search_path='' as $$
    insert into public.inventory_audit_events(item_id,item_code,actor_id,actor_name,action,operation_id,
        source,source_id,unit,quantity_scale,before_state,after_state,details,reason,created_at)
    select i.id,i.code,p_actor_id,p_actor_name,p_action,p_operation_id,p_source,p_source_id,
        i.unit,i.quantity_scale,p_before,p_after,
        p_details || jsonb_build_object('sourceCreatedAt',p_created_at),p_reason,clock_timestamp()
    from public.items i where i.id=p_item_id;
$$;

revoke all on function les_private.append_inventory_audit(uuid,uuid,text,text,uuid,text,uuid,jsonb,jsonb,jsonb,text,timestamptz)
from public,anon,authenticated,service_role;

create function les_private.capture_inventory_audit() returns trigger
language plpgsql security definer set search_path='' as $$
declare
    before_values jsonb := '{}';
    after_values jsonb := '{}';
    event_details jsonb := '{}';
    event_action text;
    saved_actor_name text;
    entry record;
begin
    if tg_table_name='inventory_item_edits' then
        event_action := 'details_edited';
        saved_actor_name := new.actor_name;

        for entry in select key,value from jsonb_each(new.changes) loop
            before_values := before_values || jsonb_build_object(entry.key,entry.value->'from');
            after_values := after_values || jsonb_build_object(entry.key,entry.value->'to');
        end loop;

    elsif tg_table_name='inventory_policy_changes' then
        event_action := 'rationing_changed';
        before_values := new.before_policy;
        after_values := new.after_policy;

    elsif tg_table_name='damage_resolutions' then
        event_action := case when new.action='repair' then 'repaired' else 'disposed' end;

        select jsonb_build_object('total',i.total,'available',i.available,'reserved',i.reserved,
            'checked_out',i.checked_out,'unusable',i.unusable) into after_values
        from public.items i where i.id=new.item_id;

        before_values := after_values || jsonb_build_object(
            'unusable',(after_values->>'unusable')::bigint + new.quantity,
            'available',(after_values->>'available')::bigint - case when new.action='repair' then new.quantity else 0 end,
            'total',(after_values->>'total')::bigint + case when new.action='dispose' then new.quantity else 0 end);

        event_details := jsonb_build_object('incidentId',new.incident_id,'quantity',new.quantity);

    elsif tg_table_name='stock_movements' then
        -- Booking allocations/returns have their own history. A repair/create already emitted its management event.
        if new.request_id is not null or new.type not in ('restock','adjust','dispose')
            or exists (select 1 from public.damage_resolutions r
                where r.item_id=new.item_id and r.actor_id=new.actor_id and r.operation_id=new.operation_id)
            or exists (select 1 from public.inventory_audit_events e where e.item_id=new.item_id
                and e.actor_id=new.actor_id and e.operation_id=new.operation_id and e.action='created') then
            return new;
        end if;

        event_action := case when new.type='restock' then 'stock_added'
            when new.type='dispose' then 'disposed'
            when (new.delta->>'available')::bigint < 0 then 'stock_removed' else 'stock_changed' end;

        saved_actor_name := new.actor_name;
        after_values := new.after_stock;
        before_values := new.after_stock;

        for entry in select key,value from jsonb_each(new.delta) loop
            before_values := before_values || jsonb_build_object(entry.key,
                (after_values->>entry.key)::bigint - (entry.value::text)::bigint);
        end loop;

        event_details := jsonb_build_object('delta',new.delta);
    end if;

    if saved_actor_name is null then
        select trim(p.first_name || ' ' || p.last_name) into saved_actor_name
        from public.profiles p where p.id=new.actor_id;
    end if;

    perform les_private.append_inventory_audit(new.item_id,new.actor_id,saved_actor_name,event_action,
        new.operation_id,tg_table_name,new.id,before_values,after_values,event_details,new.reason,new.created_at);

    return new;
end;
$$;

revoke all on function les_private.capture_inventory_audit() from public,anon,authenticated,service_role;

create trigger inventory_details_audit after insert on public.inventory_item_edits
for each row execute function les_private.capture_inventory_audit();

create trigger inventory_policy_audit after insert on public.inventory_policy_changes
for each row execute function les_private.capture_inventory_audit();

create trigger inventory_damage_audit after insert on public.damage_resolutions
for each row execute function les_private.capture_inventory_audit();

create trigger inventory_stock_audit after insert on public.stock_movements
for each row execute function les_private.capture_inventory_audit();

alter table public.inventory_operations drop constraint inventory_operations_kind_check;

alter table public.inventory_operations add constraint inventory_operations_kind_check
check (kind in ('resolve_damage','set_rationing','set_active'));

create function les_private.set_inventory_active(p_item_id uuid,p_operation_id uuid,
    p_expected_updated_at timestamptz,p_is_active boolean,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
    actor public.profiles%rowtype;
    item public.items%rowtype;
    intent jsonb;
    receipt jsonb;
    prior_state boolean;
    event_id uuid := gen_random_uuid();
begin
    actor := les_private.lifecycle_actor();

    perform les_private.operation_input(p_operation_id,p_expected_updated_at,p_reason);

    if p_is_active is null or length(trim(p_reason))=0 then raise exception 'LIFECYCLE_INVALID'; end if;

    intent := jsonb_build_object('itemId',p_item_id,'expectedUpdatedAt',p_expected_updated_at,
        'isActive',p_is_active,'reason',trim(p_reason));

    receipt := les_private.operation_receipt('set_active',p_operation_id,intent);

    if receipt is not null then return receipt; end if;

    select * into item from public.items where id=p_item_id for update;

    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;

    if item.updated_at is distinct from p_expected_updated_at then raise exception 'LIFECYCLE_STALE'; end if;

    if item.is_active=p_is_active then raise exception 'LIFECYCLE_STATE'; end if;

    prior_state := item.is_active;

    -- Retirement changes eligibility only; checked-out units and all historical references survive.
    update public.items set is_active=p_is_active where id=item.id returning * into item;

    perform les_private.append_inventory_audit(item.id,actor.id,trim(actor.first_name || ' ' || actor.last_name),
        case when p_is_active then 'reactivated' else 'retired' end,p_operation_id,'catalogue_state',event_id,
        jsonb_build_object('isActive',prior_state),jsonb_build_object('isActive',item.is_active),
        '{}',trim(p_reason),item.updated_at);

    receipt := jsonb_build_object('itemId',item.id,'operationId',p_operation_id,'updatedAt',item.updated_at,
        'isActive',item.is_active,'auditId',(select id from public.inventory_audit_events
            where source='catalogue_state' and source_id=event_id),'replayed',false);

    insert into public.inventory_operations(actor_id,operation_id,kind,item_id,payload,result)
    values(actor.id,p_operation_id,'set_active',item.id,intent,receipt);

    return receipt;
end;
$$;

revoke all on function les_private.set_inventory_active(uuid,uuid,timestamptz,boolean,text)
from public,anon,authenticated,service_role;

grant execute on function les_private.set_inventory_active(uuid,uuid,timestamptz,boolean,text) to authenticated;

create function public.set_inventory_active(p_item_id uuid,p_operation_id uuid,
    p_expected_updated_at timestamptz,p_is_active boolean,p_reason text) returns jsonb
language sql security invoker set search_path='' as $$
    select les_private.set_inventory_active(p_item_id,p_operation_id,p_expected_updated_at,p_is_active,p_reason);
$$;

revoke all on function public.set_inventory_active(uuid,uuid,timestamptz,boolean,text)
from public,anon,authenticated,service_role;

grant execute on function public.set_inventory_active(uuid,uuid,timestamptz,boolean,text) to authenticated;


create or replace function les_private.create_inventory_item(
    p_code text, p_name text, p_specification text, p_type text, p_category_id text,
    p_unit text, p_return_policy text, p_location text, p_initial_stock bigint,
    p_low_stock_threshold bigint, p_reason text default 'Initial inventory entry'
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    creation_operation uuid := gen_random_uuid();
    item public.items%rowtype;
    stock_reason text := coalesce(nullif(trim(p_reason), ''), 'Initial inventory entry');
begin
    if auth.uid() is null or coalesce(les_private.current_app_role(), '') not in ('admin', 'lab_aid') then
        raise exception 'ITEM_CREATE_FORBIDDEN';
    end if;

    select p.* into actor from public.profiles p join auth.users u on u.id = p.id
    where p.id = auth.uid() and p.is_active and p.role in ('admin', 'lab_aid')
        and u.email_confirmed_at is not null and not coalesce(u.is_anonymous, false)
        and (u.banned_until is null or u.banned_until <= now()) for share of p;

    if not found then raise exception 'ITEM_CREATE_FORBIDDEN'; end if;

    if coalesce(upper(trim(p_code)), '') !~ '^[A-Z0-9][A-Z0-9-]{0,49}$'
        or length(trim(coalesce(p_name, ''))) not between 1 and 200
        or length(coalesce(p_specification, '')) > 1000
        or length(coalesce(p_location, '')) > 200 or length(stock_reason) > 2000
        or p_type is null or p_type not in ('equipment', 'chemical', 'disposable')
        or p_unit is null or p_unit not in ('pcs', 'mL', 'L', 'mg', 'g', 'kg')
        or (p_type <> 'chemical' and p_unit <> 'pcs')
        or p_return_policy is null or p_return_policy not in ('reusable', 'consumable_reconcile', 'no_return')
        or p_initial_stock is null or p_initial_stock not between 0 and 9007199254740991
        or p_low_stock_threshold is null or p_low_stock_threshold not between 0 and 9007199254740991
        or (p_unit = 'pcs' and (p_initial_stock % 100 <> 0 or p_low_stock_threshold % 100 <> 0)) then
        raise exception 'ITEM_CREATE_INVALID';
    end if;

    perform 1 from public.categories
    where id = p_category_id and type = p_type and is_active for share;

    if not found then raise exception 'INVALID_CATEGORY_TYPE'; end if;

    insert into public.items(code, name, specification, type, category_id, unit,
        return_policy, location, total, available, low_stock_threshold)
    values(upper(trim(p_code)), trim(p_name), trim(coalesce(p_specification, '')), p_type,
        p_category_id, p_unit, p_return_policy, trim(coalesce(p_location, '')),
        p_initial_stock, p_initial_stock, p_low_stock_threshold)
    returning * into item;

    -- Even a zero-stock catalogue entry records its actor, reason and initial state.
    perform les_private.append_inventory_audit(item.id,actor.id,trim(actor.first_name || ' ' || actor.last_name),
        'created',creation_operation,'item_creation',item.id,'{}',
        jsonb_build_object('name',item.name,'specification',item.specification,'categoryId',item.category_id,
            'type',item.type,'returnPolicy',item.return_policy,'location',item.location,
            'lowStockThreshold',item.low_stock_threshold,'isActive',item.is_active,
            'stock',jsonb_build_object('total',item.total,'available',item.available,'reserved',0,'checked_out',0,'unusable',0)),
        '{}',stock_reason,item.created_at);

    if p_initial_stock > 0 then
        insert into public.stock_movements(item_id, item_code, actor_id, actor_name,
            type, delta, after_stock, reason, operation_id)
        values(item.id, item.code, actor.id, trim(actor.first_name || ' ' || actor.last_name),
            'restock', jsonb_build_object('available', p_initial_stock, 'total', p_initial_stock),
            jsonb_build_object('total', item.total, 'available', item.available,
                'reserved', 0, 'checked_out', 0, 'unusable', 0), stock_reason, creation_operation);
    end if;

    return jsonb_build_object('id', item.id, 'code', item.code, 'name', item.name);
end;
$$;

commit;
