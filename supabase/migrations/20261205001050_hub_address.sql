-- Hub address: the hub's own identity (for the hub-address Edge Function) and recording its LAN IP.
-- The Edge Function never takes a hostname from the request; it asks hub_self() who the caller is.

create function public.hub_self() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  h public.hubs%rowtype;
  v_hub uuid := app.hub_id();
begin
  if v_hub is null then
    raise exception 'not_a_hub' using errcode = '42501';
  end if;
  select * into h from public.hubs where id = v_hub;
  return jsonb_build_object('hubId', h.id, 'storeId', h.store_id, 'businessId', h.business_id,
    'hostname', h.hostname);
end
$$;

-- A hub records its own private LAN address (RFC 1918, IPv4 only) and that it was just seen.
create function public.hub_record_lan_ip(p_ip inet) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_hub uuid := app.hub_id();
begin
  if v_hub is null then
    raise exception 'not_a_hub' using errcode = '42501';
  end if;
  if p_ip is null or family(p_ip) <> 4 or masklen(p_ip) <> 32
     or not (p_ip <<= '10.0.0.0/8'::inet or p_ip <<= '172.16.0.0/12'::inet or p_ip <<= '192.168.0.0/16'::inet) then
    raise exception 'lan_ip_not_private' using errcode = 'P0001';
  end if;
  update public.hubs set lan_ip = p_ip, last_seen_at = now() where id = v_hub;
end
$$;

revoke execute on function public.hub_self(), public.hub_record_lan_ip(inet) from public, anon;
grant execute on function public.hub_self(), public.hub_record_lan_ip(inet) to authenticated;
