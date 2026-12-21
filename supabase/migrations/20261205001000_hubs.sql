-- Hubs: one hub per store with its own login (Supabase auth user, kind = 'hub'), claimed with a one-time code.
-- The Edge Function hub-credential drives the auth side; everything the database can decide is decided here.

create table public.hubs (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete restrict,
  store_id uuid not null unique references public.stores (id) on delete restrict,
  -- No FK: the auth user is deleted and re-created when a hub is replaced.
  auth_user_id uuid unique,
  hostname text not null unique,
  lan_ip inet,
  release_channel text not null default 'stable',
  claim_code_hash text,
  claim_code_expires_at timestamptz,
  revoked_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);
create index hubs_business_id_idx on public.hubs (business_id);

create table public.hub_credentials_log (
  id uuid primary key default gen_random_uuid(),
  hub_id uuid not null references public.hubs (id) on delete restrict,
  store_id uuid not null references public.stores (id) on delete restrict,
  action text not null,
  actor uuid,
  at timestamptz not null default now()
);
create index hub_credentials_log_hub_id_idx on public.hub_credentials_log (hub_id);
create index hub_credentials_log_store_id_idx on public.hub_credentials_log (store_id);

create table public.hub_claim_attempts (
  ip inet not null,
  at timestamptz not null default now()
);
create index hub_claim_attempts_ip_at_idx on public.hub_claim_attempts (ip, at);

alter table public.hubs enable row level security;
alter table public.hub_credentials_log enable row level security;
alter table public.hub_claim_attempts enable row level security;

-- No direct writes by API roles; hub_claim_attempts is not reachable at all.
revoke all on public.hubs from anon, authenticated;
revoke all on public.hub_credentials_log from anon, authenticated;
revoke all on public.hub_claim_attempts from anon, authenticated;
-- Everything except claim_code_hash is readable (subject to RLS).
grant select (id, business_id, store_id, auth_user_id, hostname, lan_ip, release_channel,
  claim_code_expires_at, revoked_at, last_seen_at, created_at) on public.hubs to authenticated;
grant select on public.hub_credentials_log to authenticated;

-- Append-only log, even for the table owner.
create function app.hub_log_append_only() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'hub_log_append_only' using errcode = 'P0001';
end
$$;
revoke execute on function app.hub_log_append_only() from public, anon, authenticated;
create trigger hub_credentials_log_no_update_delete before update or delete on public.hub_credentials_log
  for each row execute function app.hub_log_append_only();
create trigger hub_credentials_log_no_truncate before truncate on public.hub_credentials_log
  for each statement execute function app.hub_log_append_only();

-- A hub token is honoured only while its hubs row still matches it. Replacing or revoking a hub changes the row,
-- so the old box is refused at its very next call even though its JWT has not expired yet.
create or replace function app.hub_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select h.id from public.hubs h
  where (select auth.jwt()) -> 'app_metadata' ->> 'kind' = 'hub'
    and h.id = ((select auth.jwt()) -> 'app_metadata' ->> 'hub_id')::uuid
    and h.store_id = ((select auth.jwt()) -> 'app_metadata' ->> 'store_id')::uuid
    and h.business_id = ((select auth.jwt()) -> 'app_metadata' ->> 'business_id')::uuid
    and h.auth_user_id = (select auth.uid())
    and h.revoked_at is null
$$;

create or replace function app.hub_store_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select h.store_id from public.hubs h
  where (select auth.jwt()) -> 'app_metadata' ->> 'kind' = 'hub'
    and h.id = ((select auth.jwt()) -> 'app_metadata' ->> 'hub_id')::uuid
    and h.store_id = ((select auth.jwt()) -> 'app_metadata' ->> 'store_id')::uuid
    and h.business_id = ((select auth.jwt()) -> 'app_metadata' ->> 'business_id')::uuid
    and h.auth_user_id = (select auth.uid())
    and h.revoked_at is null
$$;

create or replace function app.hub_business_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select h.business_id from public.hubs h
  where (select auth.jwt()) -> 'app_metadata' ->> 'kind' = 'hub'
    and h.id = ((select auth.jwt()) -> 'app_metadata' ->> 'hub_id')::uuid
    and h.store_id = ((select auth.jwt()) -> 'app_metadata' ->> 'store_id')::uuid
    and h.business_id = ((select auth.jwt()) -> 'app_metadata' ->> 'business_id')::uuid
    and h.auth_user_id = (select auth.uid())
    and h.revoked_at is null
$$;

-- Policies
create policy hubs_select on public.hubs for select to authenticated
  using (
    business_id in (select app.my_business_ids())
    or (select app.is_platform_admin())
    or id = (select app.hub_id())
  );

create policy hub_credentials_log_select on public.hub_credentials_log for select to authenticated
  using (
    store_id in (select s.id from public.stores s where s.business_id in (select app.my_business_ids()))
    or (select app.is_platform_admin())
  );

-- Owner/admin of the store's business, or a platform admin: issue a one-time claim code (first install and
-- "Replace hub"). The code is returned once; only its hash is stored.
create function public.hub_issue_claim_code(p_store uuid, p_hub_domain text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.stores%rowtype;
  h public.hubs%rowtype;
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  bytes bytea := extensions.gen_random_bytes(10);
  idbytes bytea := extensions.gen_random_bytes(8);
  raw text := '';
  hostid text := '';
  i int;
begin
  select * into s from public.stores where id = p_store;
  if not found then
    raise exception 'store_not_found' using errcode = 'P0002';
  end if;
  if not (app.has_role(s.business_id, array['owner', 'admin']) or app.is_platform_admin()) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  for i in 0..9 loop
    raw := raw || substr(alphabet, (get_byte(bytes, i) & 31) + 1, 1);
  end loop;
  for i in 0..7 loop
    hostid := hostid || lower(substr(alphabet, (get_byte(idbytes, i) & 31) + 1, 1));
  end loop;

  select * into h from public.hubs where store_id = p_store for update;
  if not found then
    insert into public.hubs (business_id, store_id, hostname)
    values (s.business_id, s.id, 'h-' || hostid || '.hub.' || lower(p_hub_domain))
    returning * into h;
  end if;
  update public.hubs
    set claim_code_hash = app.pairing_code_hash(raw), claim_code_expires_at = now() + interval '24 hours'
    where id = h.id;
  insert into public.hub_credentials_log (hub_id, store_id, action, actor)
  values (h.id, h.store_id, 'issue-claim-code', (select auth.uid()));

  return jsonb_build_object('claimCode', substr(raw, 1, 5) || '-' || substr(raw, 6, 5),
    'hostname', h.hostname, 'hubId', h.id);
end
$$;

-- Service role only (the Edge Function): consume a claim code. Single use; failures are rate limited per IP.
create function public.hub_claim(p_code text, p_ip inet) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_hash text;
  h public.hubs%rowtype;
begin
  delete from public.hub_claim_attempts where at < now() - interval '1 day';
  if (select count(*) from public.hub_claim_attempts where ip = p_ip and at > now() - interval '10 minutes') >= 10 then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  begin
    v_hash := app.pairing_code_hash(p_code);
  exception when others then
    v_hash := null;
  end;

  if v_hash is not null then
    select * into h from public.hubs
      where claim_code_hash = v_hash and claim_code_expires_at > now()
      for update;
  end if;
  if v_hash is null or not found then
    insert into public.hub_claim_attempts (ip) values (p_ip);
    return jsonb_build_object('status', 'invalid');
  end if;

  update public.hubs set claim_code_hash = null, claim_code_expires_at = null where id = h.id;
  insert into public.hub_credentials_log (hub_id, store_id, action, actor) values (h.id, h.store_id, 'claim', null);
  return jsonb_build_object('status', 'ok', 'hubId', h.id, 'storeId', h.store_id, 'businessId', h.business_id,
    'hostname', h.hostname, 'previousAuthUserId', h.auth_user_id);
end
$$;

-- Service role only: records the freshly created auth user. Re-enables a revoked hub.
create function public.hub_set_auth_user(p_hub uuid, p_user uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  h public.hubs%rowtype;
begin
  update public.hubs set auth_user_id = p_user, revoked_at = null where id = p_hub returning * into h;
  if not found then
    raise exception 'hub_not_found' using errcode = 'P0002';
  end if;
  insert into public.hub_credentials_log (hub_id, store_id, action, actor)
  values (h.id, h.store_id, 'credential-issued', null);
end
$$;

-- Owner/admin or platform admin: cut a hub off. The Edge Function then bans its auth user.
create function public.hub_revoke(p_store uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.stores%rowtype;
  h public.hubs%rowtype;
begin
  select * into s from public.stores where id = p_store;
  if not found then
    raise exception 'hub_not_found' using errcode = 'P0002';
  end if;
  if not (app.has_role(s.business_id, array['owner', 'admin']) or app.is_platform_admin()) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select * into h from public.hubs where store_id = p_store for update;
  if not found then
    raise exception 'hub_not_found' using errcode = 'P0002';
  end if;
  update public.hubs set revoked_at = now() where id = h.id;
  insert into public.hub_credentials_log (hub_id, store_id, action, actor)
  values (h.id, h.store_id, 'revoke', (select auth.uid()));
  return jsonb_build_object('hubId', h.id, 'authUserId', h.auth_user_id);
end
$$;

revoke execute on function public.hub_issue_claim_code(uuid, text), public.hub_revoke(uuid)
  from public, anon;
grant execute on function public.hub_issue_claim_code(uuid, text), public.hub_revoke(uuid) to authenticated;
revoke execute on function public.hub_claim(text, inet), public.hub_set_auth_user(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.hub_claim(text, inet), public.hub_set_auth_user(uuid, uuid) to service_role;
