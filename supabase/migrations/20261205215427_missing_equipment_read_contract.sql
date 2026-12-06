-- Staff investigation and owner-visible history share one bounded, guarded projection.
-- Historical totals are rebuilt from immutable resolutions, not today's incident counters.
create function les_private.get_booking_missing(
    p_request_id uuid, p_page integer default 1, p_limit integer default 20,
    p_at timestamptz default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor_role text := les_private.current_app_role();
    booking public.requests%rowtype;
    cutoff timestamptz := coalesce(p_at, clock_timestamp());
    result jsonb;
begin
    if auth.uid() is null or coalesce(actor_role, '') not in ('admin','lab_aid','student') then
        raise exception 'LIFECYCLE_FORBIDDEN';
    end if;

    if p_request_id is null or p_page is null or p_page not between 1 and 10000
        or p_limit is null or p_limit not between 1 and 20
        or not isfinite(cutoff) or cutoff > clock_timestamp() then
        raise exception 'LIFECYCLE_INVALID';
    end if;

    -- Serialize this read with booking mutations so balances and version belong together.
    select * into booking from public.requests
    where id = p_request_id and (actor_role <> 'student' or requester_id = auth.uid()) for share;

    if not found then
        raise exception 'LIFECYCLE_NOT_FOUND';
    end if;

    cutoff := coalesce(p_at, clock_timestamp());

    with incidents as (
        select m.*, ri.item_name,
            coalesce((select sum(r.quantity) from public.missing_resolutions r
                where r.incident_id=m.id and r.created_at <= cutoff and r.outcome <> 'loss'),0)::bigint as found_quantity,
            coalesce((select sum(r.quantity) from public.missing_resolutions r
                where r.incident_id=m.id and r.created_at <= cutoff and r.outcome = 'loss'),0)::bigint as loss_quantity
        from public.missing_incidents m join public.request_items ri on ri.id=m.request_item_id
        where m.request_id=booking.id and m.created_at <= cutoff
    ), selected as (
        select * from incidents order by created_at desc,id
        offset (p_page-1)*p_limit limit p_limit
    )
    select jsonb_build_object(
        'requestId',booking.id,'reference',booking.request_no,'updatedAt',booking.updated_at,
        'at',p_at,'page',p_page,'limit',p_limit,'total',(select count(*) from incidents),
        'balances',coalesce((select jsonb_agg(jsonb_build_object('requestItemId',request_item_id,'unresolved',quantity))
            from (select request_item_id,sum(qty_flagged-found_quantity-loss_quantity)::bigint as quantity
                from incidents group by request_item_id) balances),'[]'::jsonb),
        'incidents',coalesce((select jsonb_agg(jsonb_build_object(
            'id',m.id,'requestItemId',m.request_item_id,'name',m.item_name,'unit',m.unit,
            'flagged',m.qty_flagged,'found',m.found_quantity,'loss',m.loss_quantity,
            'unresolved',m.qty_flagged-m.found_quantity-m.loss_quantity,
            'actor',case when actor_role='student' then 'Lab staff' else
                coalesce((select concat_ws(' ',p.first_name,p.last_name) from public.profiles p where p.id=m.actor_id),'Lab staff') end,
            'createdAt',m.created_at,'notes',m.notes,
            'resolutionCount',(select count(*) from public.missing_resolutions r where r.incident_id=m.id and r.created_at <= cutoff),
            'resolutions',coalesce((select jsonb_agg(entry order by created_at desc,id) from (
                select r.id,r.created_at,jsonb_build_object('id',r.id,'outcome',r.outcome,'quantity',r.quantity,
                    'actor',case when actor_role='student' then 'Lab staff' else concat_ws(' ',p.first_name,p.last_name) end,
                    'createdAt',r.created_at,'reason',r.reason) as entry
                from public.missing_resolutions r join public.profiles p on p.id=r.actor_id
                where r.incident_id=m.id and r.created_at <= cutoff
                order by r.created_at desc,r.id limit 20
            ) resolutions),'[]'::jsonb)
        ) order by m.created_at desc,m.id) from selected m),'[]'::jsonb)
    ) into result;

    return result;
end;
$$;

create function public.get_booking_missing(
    p_request_id uuid, p_page integer default 1, p_limit integer default 20,
    p_at timestamptz default null
) returns jsonb language sql security invoker set search_path = '' as $$
    select les_private.get_booking_missing(p_request_id,p_page,p_limit,p_at);
$$;

revoke all on function public.get_booking_missing(uuid,integer,integer,timestamptz),
    les_private.get_booking_missing(uuid,integer,integer,timestamptz) from public,anon,authenticated;

grant execute on function public.get_booking_missing(uuid,integer,integer,timestamptz),
    les_private.get_booking_missing(uuid,integer,integer,timestamptz) to authenticated;
