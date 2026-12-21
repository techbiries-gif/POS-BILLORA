-- Tax settings, sales categories, tenders, void reasons, platform supplier info, create_business().

-- tax_settings: exactly one row per business, created by create_business().
create table public.tax_settings (
  business_id uuid primary key references public.businesses (id) on delete restrict,
  vat_rate_bp int not null default 1200 check (vat_rate_bp between 0 and 10000),
  sc_discount_bp int not null default 2000 check (sc_discount_bp between 0 and 10000),
  pwd_discount_bp int not null default 2000 check (pwd_discount_bp between 0 and 10000),
  rounding text not null default 'truncate' check (rounding in ('truncate', 'half-up')),
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create function app.tax_settings_bump_version() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.version = old.version + 1;
  new.updated_at = now();
  return new;
end
$$;
revoke execute on function app.tax_settings_bump_version() from public, anon, authenticated;
create trigger tax_settings_bump_version before update on public.tax_settings
  for each row execute function app.tax_settings_bump_version();

create table public.sales_categories (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete restrict,
  name text not null,
  price_level smallint not null default 1 check (price_level between 1 and 10),
  tax_class_override text check (tax_class_override in ('vatable', 'vat-exempt', 'zero-rated')),
  service_charge_bp int not null default 0 check (service_charge_bp between 0 and 2000),
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, name)
);
create index sales_categories_business_id_idx on public.sales_categories (business_id);

create table public.tender_types (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete restrict,
  code text not null,
  name text not null,
  kind text not null check (kind in ('cash', 'card', 'ewallet', 'other')),
  opens_drawer boolean not null default false,
  allows_change boolean not null default false,
  requires_reference boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, code)
);
create index tender_types_business_id_idx on public.tender_types (business_id);

-- Code is unique per kind (core's VoidReason): the same reason code exists for each kind.
create table public.void_reasons (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete restrict,
  code text not null,
  label text not null,
  kind text not null check (kind in ('line-void', 'invoice-void', 'refund')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, kind, code)
);
create index void_reasons_business_id_idx on public.void_reasons (business_id);

-- Single-row platform supplier info (core SupplierInfo).
create table public.platform_settings (
  id boolean primary key default true check (id),
  supplier_name text not null,
  supplier_address text not null,
  supplier_tin text not null check (supplier_tin ~ '^\d{9}$'),
  accreditation_no text not null,
  accreditation_issued_on date not null,
  accreditation_valid_until date,
  updated_at timestamptz not null default now()
);

create trigger sales_categories_touch_updated_at before update on public.sales_categories
  for each row execute function app.touch_updated_at();
create trigger tender_types_touch_updated_at before update on public.tender_types
  for each row execute function app.touch_updated_at();
create trigger void_reasons_touch_updated_at before update on public.void_reasons
  for each row execute function app.touch_updated_at();
create trigger platform_settings_touch_updated_at before update on public.platform_settings
  for each row execute function app.touch_updated_at();

alter table public.tax_settings enable row level security;
alter table public.sales_categories enable row level security;
alter table public.tender_types enable row level security;
alter table public.void_reasons enable row level security;
alter table public.platform_settings enable row level security;

-- tax_settings: rows are created by create_business() only; version is trigger-kept.
revoke all on public.tax_settings from anon;
revoke insert, update, delete, truncate on public.tax_settings from authenticated;
grant update (vat_rate_bp, sc_discount_bp, pwd_discount_bp, rounding) on public.tax_settings to authenticated;

-- No deletes: deactivate with active = false.
revoke delete, truncate on public.sales_categories, public.tender_types, public.void_reasons,
  public.platform_settings from anon, authenticated;
revoke insert, update on public.sales_categories, public.tender_types, public.void_reasons,
  public.platform_settings from anon;

create policy tax_settings_select on public.tax_settings for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));
create policy tax_settings_update on public.tax_settings for update to authenticated
  using (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()))
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));

create policy sales_categories_select on public.sales_categories for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));
create policy sales_categories_insert on public.sales_categories for insert to authenticated
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));
create policy sales_categories_update on public.sales_categories for update to authenticated
  using (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()))
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));

create policy tender_types_select on public.tender_types for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));
create policy tender_types_insert on public.tender_types for insert to authenticated
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));
create policy tender_types_update on public.tender_types for update to authenticated
  using (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()))
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));

create policy void_reasons_select on public.void_reasons for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));
create policy void_reasons_insert on public.void_reasons for insert to authenticated
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));
create policy void_reasons_update on public.void_reasons for update to authenticated
  using (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()))
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));

-- Any signed-in user (back office and hubs) may read the supplier info.
create policy platform_settings_select on public.platform_settings for select to authenticated
  using (true);
create policy platform_settings_insert on public.platform_settings for insert to authenticated
  with check ((select app.is_platform_admin()));
create policy platform_settings_update on public.platform_settings for update to authenticated
  using ((select app.is_platform_admin()))
  with check ((select app.is_platform_admin()));

-- create_business: platform admins only. Creates the business and its PH defaults; no membership.
create function public.create_business(p jsonb) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  bid uuid;
  vat boolean := (p ->> 'vatRegistered')::boolean;
begin
  if not (select app.is_platform_admin()) then
    raise exception 'not_platform_admin' using errcode = '42501';
  end if;

  insert into public.businesses (registered_name, trade_name, tin, head_office_branch_code,
    registered_address, vat_registered)
  values (
    p ->> 'registeredName',
    nullif(p ->> 'tradeName', ''),
    p ->> 'tin',
    coalesce(nullif(p ->> 'headOfficeBranchCode', ''), '00000'),
    p ->> 'registeredAddress',
    vat
  )
  returning id into bid;

  insert into public.tax_settings (business_id, vat_rate_bp)
  values (bid, case when vat then 1200 else 0 end);

  insert into public.sales_categories (business_id, name, price_level, service_charge_bp, sort_order) values
    (bid, 'Dine In', 1, 0, 1),
    (bid, 'Take Out', 1, 0, 2);

  insert into public.tender_types (business_id, code, name, kind, opens_drawer, allows_change, requires_reference) values
    (bid, 'CASH', 'Cash', 'cash', true, true, false),
    (bid, 'CARD', 'Card', 'card', false, false, true),
    (bid, 'GCASH', 'GCash', 'ewallet', false, false, true);

  insert into public.void_reasons (business_id, code, label, kind)
  select bid, r.code, r.label, k.kind
  from (values ('line-void'), ('invoice-void'), ('refund')) as k (kind)
  cross join (values
    ('WRONG-ITEM', 'Wrong item'),
    ('CUSTOMER-CHANGED', 'Customer changed mind'),
    ('DAMAGED', 'Damaged / spoiled'),
    ('OTHER', 'Other')
  ) as r (code, label);

  return bid;
end
$$;
revoke execute on function public.create_business(jsonb) from public, anon;
grant execute on function public.create_business(jsonb) to authenticated, service_role;
