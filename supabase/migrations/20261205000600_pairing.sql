-- Till pairing codes: one active, hashed, expiring code per till, issued from the back office.
-- The hub verifies codes offline against StoreMasterData.tillPairing (sha256 hex, same as core pairingCodeHash).

create table public.till_pairing_codes (
  till_id uuid primary key references public.tills (id) on delete restrict,
  business_id uuid not null references public.businesses (id) on delete restrict,
  store_id uuid not null references public.stores (id) on delete restrict,
  code_hash text not null,
  expires_at timestamptz not null,
  issued_by uuid,
  issued_at timestamptz not null default now()
);
create index till_pairing_codes_business_id_idx on public.till_pairing_codes (business_id);
create index till_pairing_codes_store_id_idx on public.till_pairing_codes (store_id);

alter table public.till_pairing_codes enable row level security;
-- No policies and no grants: the hash is never readable through the API (use till_pairing_status).
revoke all on public.till_pairing_codes from anon, authenticated;

-- Identical to core normalizePairingCode + pairingCodeHash.
create function app.pairing_code_hash(code text) returns text
language plpgsql immutable set search_path = ''
as $$
declare
  n text := translate(upper(coalesce(code, '')), 'OIL', '011');
begin
  n := regexp_replace(n, '[\s-]', '', 'g');
  if n !~ '^[0-9A-HJKMNP-TV-Z]+$' then
    raise exception 'pairing_code_invalid' using errcode = 'P0001';
  end if;
  return encode(extensions.digest(convert_to(n, 'UTF8'), 'sha256'), 'hex');
end
$$;

-- Internal: upserts the hash for a till (a new code replaces the old). Authorization is done by the caller
-- (issue_till_pairing_code); this function is not executable by API roles.
create function app.store_till_pairing_code(p_till uuid, p_code text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tills%rowtype;
begin
  select * into t from public.tills where id = p_till;
  if not found then
    raise exception 'till_not_found' using errcode = 'P0002';
  end if;
  if not t.active then
    raise exception 'till_inactive' using errcode = 'P0001';
  end if;
  insert into public.till_pairing_codes (till_id, business_id, store_id, code_hash, expires_at, issued_by, issued_at)
  values (t.id, t.business_id, t.store_id, app.pairing_code_hash(p_code), now() + interval '24 hours',
          (select auth.uid()), now())
  on conflict (till_id) do update
    set business_id = excluded.business_id, store_id = excluded.store_id, code_hash = excluded.code_hash,
        expires_at = excluded.expires_at, issued_by = excluded.issued_by, issued_at = excluded.issued_at;
end
$$;

create function public.issue_till_pairing_code(p_till uuid) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tills%rowtype;
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  bytes bytea := extensions.gen_random_bytes(10);
  raw text := '';
  i int;
begin
  select * into t from public.tills where id = p_till;
  if not found then
    raise exception 'till_not_found' using errcode = 'P0002';
  end if;
  if not (app.has_role(t.business_id, array['owner', 'admin']) or app.is_platform_admin()) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  for i in 0..9 loop
    -- 256 is a multiple of 32, so (byte & 31) is uniform over the alphabet
    raw := raw || substr(alphabet, (get_byte(bytes, i) & 31) + 1, 1);
  end loop;
  perform app.store_till_pairing_code(p_till, raw);
  return substr(raw, 1, 5) || '-' || substr(raw, 6, 5);
end
$$;

revoke execute on function app.pairing_code_hash(text), app.store_till_pairing_code(uuid, text) from public, anon, authenticated;
revoke execute on function public.issue_till_pairing_code(uuid) from public, anon;
grant execute on function public.issue_till_pairing_code(uuid) to authenticated;

-- The base table is unreadable by API roles, so visibility is enforced in a security definer function
-- and exposed through a security_invoker view (every public view must be security_invoker).
create function app.till_pairing_status_rows()
returns table (till_id uuid, business_id uuid, store_id uuid, expires_at timestamptz, issued_at timestamptz, issued_by uuid)
language sql stable security definer set search_path = ''
as $$
  select c.till_id, c.business_id, c.store_id, c.expires_at, c.issued_at, c.issued_by
  from public.till_pairing_codes c
  where c.business_id in (select app.my_business_ids()) or (select app.is_platform_admin())
$$;
revoke execute on function app.till_pairing_status_rows() from public, anon;
grant execute on function app.till_pairing_status_rows() to authenticated;

create view public.till_pairing_status with (security_invoker = true) as
  select till_id, business_id, store_id, expires_at, issued_at, issued_by from app.till_pairing_status_rows();
revoke all on public.till_pairing_status from anon, authenticated;
grant select on public.till_pairing_status to authenticated;
