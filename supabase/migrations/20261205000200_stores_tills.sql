-- Stores, printers and tills with BIR registration fields.

create table public.stores (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete restrict,
  name text not null,
  address text not null,
  branch_code text not null check (branch_code ~ '^\d{3,5}$'),
  business_day_cutoff time not null default '05:00',
  receipt_footer_lines text[] not null default '{}',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, branch_code)
);
create index stores_business_id_idx on public.stores (business_id);

create table public.printers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete restrict,
  store_id uuid not null references public.stores (id) on delete restrict,
  name text not null,
  host text not null check (host ~ '^(\d{1,3}\.){3}\d{1,3}$|^[a-z0-9.-]+$'),
  port int not null default 9100 check (port between 1 and 65535),
  width smallint not null default 48 check (width in (42, 48)),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index printers_business_id_idx on public.printers (business_id);
create index printers_store_id_idx on public.printers (store_id);

create table public.tills (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete restrict,
  store_id uuid not null references public.stores (id) on delete restrict,
  name text not null,
  min text not null,
  machine_serial_no text not null,
  ptu_no text not null,
  ptu_issued_on date,
  invoice_serial_width smallint not null default 10 check (invoice_serial_width >= 6),
  receipt_printer_id uuid references public.printers (id) on delete restrict,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, min)
);
create index tills_business_id_idx on public.tills (business_id);
create index tills_store_id_idx on public.tills (store_id);
create index tills_receipt_printer_id_idx on public.tills (receipt_printer_id);

create trigger stores_touch_updated_at before update on public.stores
  for each row execute function app.touch_updated_at();
create trigger printers_touch_updated_at before update on public.printers
  for each row execute function app.touch_updated_at();
create trigger tills_touch_updated_at before update on public.tills
  for each row execute function app.touch_updated_at();

-- Placeholder; Task 9 redefines it against journal_events.
create or replace function app.till_has_events(till uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select false $$;
revoke execute on function app.till_has_events(uuid) from public, anon;
grant execute on function app.till_has_events(uuid) to authenticated, service_role;

-- Consistency triggers (read across RLS, hence security definer).
create function app.printers_check_consistency() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.stores s where s.id = new.store_id and s.business_id = new.business_id) then
    raise exception 'store_business_mismatch' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create function app.tills_check_consistency() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.stores s where s.id = new.store_id and s.business_id = new.business_id) then
    raise exception 'store_business_mismatch' using errcode = 'P0001';
  end if;
  if new.receipt_printer_id is not null and not exists (
    select 1 from public.printers p
    where p.id = new.receipt_printer_id and p.store_id = new.store_id and p.business_id = new.business_id
  ) then
    raise exception 'printer_store_mismatch' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create function app.tills_lock_bir_fields() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (new.min, new.machine_serial_no, new.store_id, new.invoice_serial_width)
       is distinct from (old.min, old.machine_serial_no, old.store_id, old.invoice_serial_width)
     and app.till_has_events(old.id) then
    raise exception 'till_registration_locked' using errcode = 'P0001';
  end if;
  return new;
end
$$;

revoke execute on function app.printers_check_consistency(), app.tills_check_consistency(),
  app.tills_lock_bir_fields() from public, anon, authenticated;

create trigger printers_check_consistency before insert or update on public.printers
  for each row execute function app.printers_check_consistency();
create trigger tills_check_consistency before insert or update on public.tills
  for each row execute function app.tills_check_consistency();
create trigger tills_lock_bir_fields before update on public.tills
  for each row execute function app.tills_lock_bir_fields();

alter table public.stores enable row level security;
alter table public.printers enable row level security;
alter table public.tills enable row level security;

-- No deletes: deactivate with active = false.
revoke delete, truncate on public.stores, public.printers, public.tills from anon, authenticated;
revoke insert, update on public.stores, public.printers, public.tills from anon;

create policy stores_select on public.stores for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));
create policy stores_insert on public.stores for insert to authenticated
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));
create policy stores_update on public.stores for update to authenticated
  using (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()))
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));

create policy printers_select on public.printers for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));
create policy printers_insert on public.printers for insert to authenticated
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));
create policy printers_update on public.printers for update to authenticated
  using (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()))
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));

create policy tills_select on public.tills for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));
create policy tills_insert on public.tills for insert to authenticated
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));
create policy tills_update on public.tills for update to authenticated
  using (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()))
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));
