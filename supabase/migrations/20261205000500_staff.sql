-- Staff (core StaffUser) and PIN hashes. Hashes are PBKDF2 written only by the set-staff-pin
-- Edge Function (service role); back-office users can never read or write pin_hash.

create table public.staff (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete restrict,
  employee_no text not null,
  name text not null,
  role text not null check (role in ('cashier', 'supervisor', 'manager')),
  pin_hash text check (pin_hash is null or pin_hash ~ '^pbkdf2-sha256\$[0-9]+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$'),
  -- Empty store_ids = all stores.
  store_ids uuid[] not null default '{}',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, employee_no)
);
create index staff_business_id_idx on public.staff (business_id);

create trigger staff_touch_updated_at before update on public.staff
  for each row execute function app.touch_updated_at();

-- Every store_ids element must be a store of the same business.
create function app.staff_check_stores() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (
    select 1 from unnest(new.store_ids) sid
    where not exists (
      select 1 from public.stores s where s.id = sid and s.business_id = new.business_id
    )
  ) then
    raise exception 'staff_store_mismatch' using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke execute on function app.staff_check_stores() from public, anon, authenticated;

create trigger staff_check_stores before insert or update of store_ids, business_id on public.staff
  for each row execute function app.staff_check_stores();

alter table public.staff enable row level security;

-- Column-level privileges: replace the default table grants so pin_hash is unreachable.
revoke all on public.staff from anon, authenticated;
grant select (id, business_id, employee_no, name, role, store_ids, active, created_at, updated_at)
  on public.staff to authenticated;
grant insert (business_id, employee_no, name, role, store_ids, active)
  on public.staff to authenticated;
grant update (employee_no, name, role, store_ids, active) on public.staff to authenticated;
-- No delete: deactivate instead.

create policy staff_select on public.staff for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));

create policy staff_insert on public.staff for insert to authenticated
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));

create policy staff_update on public.staff for update to authenticated
  using (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()))
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));

-- has_pin without exposing the hash: definer helper, answers only for staff the caller can see.
create function app.staff_has_pin(p_staff uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select s.pin_hash is not null
    from public.staff s
    where s.id = p_staff
      and (s.business_id in (select app.my_business_ids()) or (select app.is_platform_admin()))
  ), false)
$$;
revoke execute on function app.staff_has_pin(uuid) from public, anon;
grant execute on function app.staff_has_pin(uuid) to authenticated, service_role;

create view public.staff_public with (security_invoker = true) as
  select s.id, s.business_id, s.employee_no, s.name, s.role, s.store_ids, s.active,
    s.created_at, s.updated_at, app.staff_has_pin(s.id) as has_pin
  from public.staff s;
revoke all on public.staff_public from anon, authenticated;
grant select on public.staff_public to authenticated;

-- Authorization for the set-staff-pin Edge Function (called with the caller's JWT).
create function public.can_set_staff_pin(p_staff uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.staff s
    where s.id = p_staff
      and (app.has_role(s.business_id, array['owner', 'admin']) or (select app.is_platform_admin()))
  )
$$;
revoke execute on function public.can_set_staff_pin(uuid) from public, anon;
grant execute on function public.can_set_staff_pin(uuid) to authenticated;

-- Write path for the hash: service role only (the Edge Function).
create function public.set_staff_pin_hash(p_staff uuid, p_hash text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.staff set pin_hash = p_hash where id = p_staff;
  if not found then
    raise exception 'staff_not_found' using errcode = 'P0002';
  end if;
end
$$;
revoke execute on function public.set_staff_pin_hash(uuid, text) from public, anon, authenticated;
grant execute on function public.set_staff_pin_hash(uuid, text) to service_role;
