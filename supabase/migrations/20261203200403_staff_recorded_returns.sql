begin;

-- Preserve legacy reports as history. New return records are staff observations of a handover.
alter table public.return_requests
    add column source text not null default 'student_report' check (source in ('student_report','staff_handover')),
    add column recorded_by uuid references public.profiles(id),
    add constraint staff_handover_actor_required check (source <> 'staff_handover' or recorded_by is not null);

alter table public.lifecycle_operations drop constraint lifecycle_operations_kind_check;
alter table public.lifecycle_operations add constraint lifecycle_operations_kind_check check (
    kind in ('pickup','submit_return','inspect_return','record_return','flag_missing','resolve_loss',
        'record_chemical_usage','correct_chemical_usage')
);

create function les_private.record_booking_return(p_request_id uuid, p_operation_id uuid,
    p_expected_updated_at timestamptz, p_items jsonb, p_notes text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor public.profiles%rowtype;
    booking public.requests%rowtype;
    fulfillment public.request_fulfillments%rowtype;
    returned public.return_requests%rowtype;
    line jsonb;
    lines jsonb;
    intent jsonb;
    result jsonb;
    inspection_lines jsonb := '[]'::jsonb;
    return_item_id uuid;
    good bigint;
    damaged bigint;
    inspection_operation uuid;
begin
    actor := les_private.lifecycle_actor();
    perform les_private.operation_input(p_operation_id,p_expected_updated_at,p_notes);
    lines := les_private.operation_lines(p_items,'requestItemId',array['requestItemId','good','damaged','notes']);
    intent := jsonb_build_object('requestId',p_request_id,'expectedUpdatedAt',p_expected_updated_at,'items',lines,'notes',trim(p_notes));
    result := les_private.operation_receipt('record_return',p_operation_id,intent);
    if result is not null then return result; end if;

    select * into booking from public.requests where id=p_request_id for update;
    if not found then raise exception 'LIFECYCLE_NOT_FOUND'; end if;
    if booking.updated_at is distinct from p_expected_updated_at then raise exception 'LIFECYCLE_STALE'; end if;
    if booking.status not in ('claimed','return_pending') then raise exception 'LIFECYCLE_STATE'; end if;

    -- The request lock serializes returns with pickup, loss, legacy inspection and chemical accounting.
    for line in select value from jsonb_array_elements(lines) loop
        select * into fulfillment from public.request_fulfillments
        where request_item_id=(line->>'requestItemId')::uuid and request_id=booking.id for update;
        if not found or not fulfillment.is_returnable then raise exception 'LIFECYCLE_QUANTITY'; end if;
        good := les_private.operation_quantity(line,'good',fulfillment.unit);
        damaged := les_private.operation_quantity(line,'damaged',fulfillment.unit);
        if good+damaged <= 0 or good+damaged > fulfillment.qty_outstanding then raise exception 'LIFECYCLE_QUANTITY'; end if;
        if damaged > 0 and length(line->>'notes')=0 then raise exception 'LIFECYCLE_INVALID'; end if;
    end loop;

    insert into public.return_requests(request_id,requester_id,notes,source,recorded_by)
    values(booking.id,booking.requester_id,trim(p_notes),'staff_handover',actor.id) returning * into returned;

    for line in select value from jsonb_array_elements(lines) loop
        select * into fulfillment from public.request_fulfillments where request_item_id=(line->>'requestItemId')::uuid;
        insert into public.return_request_items(return_request_id,request_id,request_item_id,unit,qty_reported)
        values(returned.id,booking.id,fulfillment.request_item_id,fulfillment.unit,
            (line->>'good')::bigint+(line->>'damaged')::bigint) returning id into return_item_id;
        inspection_lines := inspection_lines || jsonb_build_array(jsonb_build_object(
            'returnItemId',return_item_id,'good',line->'good','damaged',line->'damaged','notReceived',0,'notes',line->>'notes'));
    end loop;

    -- Reuse guarded stock/damage/ledger/closure logic in this same transaction, with no student event.
    update public.requests set status='return_pending' where id=booking.id;
    inspection_operation := md5('staff-return-inspection:' || actor.id::text || ':' || p_operation_id::text)::uuid;
    result := les_private.inspect_return_request(returned.id,inspection_operation,returned.updated_at,inspection_lines,p_notes)
        || jsonb_build_object('operationId',p_operation_id);

    -- The receipt stores the public handover intent, not internally generated return-item UUIDs.
    insert into public.lifecycle_operations(actor_id,operation_id,kind,request_id,payload,result)
    values(actor.id,p_operation_id,'record_return',booking.id,intent,result);
    return result;
end;
$$;

create function public.record_booking_return(p_request_id uuid,p_operation_id uuid,
    p_expected_updated_at timestamptz,p_items jsonb,p_notes text default '') returns jsonb
language sql security invoker set search_path = '' as $$
    select les_private.record_booking_return(p_request_id,p_operation_id,p_expected_updated_at,p_items,p_notes);
$$;

revoke all on function les_private.record_booking_return(uuid,uuid,timestamptz,jsonb,text),
    public.record_booking_return(uuid,uuid,timestamptz,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function les_private.record_booking_return(uuid,uuid,timestamptz,jsonb,text),
    public.record_booking_return(uuid,uuid,timestamptz,jsonb,text) to authenticated;

-- Retire student initiation, including direct RPC access; preserve functions/rows for historical audits.
revoke all on function public.submit_return_request(uuid,uuid,timestamptz,jsonb,text),
    les_private.submit_return_request(uuid,uuid,timestamptz,jsonb,text) from public,anon,authenticated,service_role;

commit;
