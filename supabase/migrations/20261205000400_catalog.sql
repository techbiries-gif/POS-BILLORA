-- Catalog: departments, PLUs, 10 price levels and import_plus(). One list per business (no store_id).

create table public.departments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete restrict,
  code text not null,
  name text not null,
  created_at timestamptz not null default now(),
  unique (business_id, code)
);
create index departments_business_id_idx on public.departments (business_id);

-- tax_class: Annex E item 22; zero-rated covers PEZA locators.
create table public.plus (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete restrict,
  code text not null check (code ~ '^[0-9A-Za-z-]{1,20}$'),
  name text not null,
  name_alt text,
  department_id uuid references public.departments (id) on delete restrict,
  tax_class text not null default 'vatable' check (tax_class in ('vatable', 'vat-exempt', 'zero-rated')),
  sc_pwd_eligible boolean not null default true,
  open_price boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, code)
);
create index plus_business_id_idx on public.plus (business_id);
create index plus_department_id_idx on public.plus (department_id);

-- A missing level means "not sold at this level" (null in core's prices array).
create table public.plu_prices (
  plu_id uuid not null references public.plus (id) on delete restrict,
  business_id uuid not null references public.businesses (id) on delete restrict,
  level smallint not null check (level between 1 and 10),
  price bigint not null check (price >= 0),
  created_at timestamptz not null default now(),
  primary key (plu_id, level)
);
create index plu_prices_business_id_idx on public.plu_prices (business_id);

create trigger plus_touch_updated_at before update on public.plus
  for each row execute function app.touch_updated_at();

-- Cross-table tenant consistency (definer so the lookup is not subject to the caller's RLS).
create function app.plus_check_department() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.department_id is not null and not exists (
    select 1 from public.departments d where d.id = new.department_id and d.business_id = new.business_id
  ) then
    raise exception 'department_business_mismatch' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create function app.plu_prices_check_business() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.plus p where p.id = new.plu_id and p.business_id = new.business_id
  ) then
    raise exception 'plu_business_mismatch' using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke execute on function app.plus_check_department(), app.plu_prices_check_business()
  from public, anon, authenticated;

create trigger plus_check_department before insert or update on public.plus
  for each row execute function app.plus_check_department();
create trigger plu_prices_check_business before insert or update on public.plu_prices
  for each row execute function app.plu_prices_check_business();

alter table public.departments enable row level security;
alter table public.plus enable row level security;
alter table public.plu_prices enable row level security;

-- Grants: no anon access; no deletes except plu_prices (clearing a level = not sold there);
-- identity columns (business_id, plu_id, level) are not updatable.
revoke all on public.departments, public.plus, public.plu_prices from anon;
revoke delete, truncate on public.departments, public.plus from authenticated;
revoke truncate on public.plu_prices from authenticated;
revoke update on public.departments, public.plus, public.plu_prices from authenticated;
grant update (code, name) on public.departments to authenticated;
grant update (code, name, name_alt, department_id, tax_class, sc_pwd_eligible, open_price, active)
  on public.plus to authenticated;
grant update (price) on public.plu_prices to authenticated;

create policy departments_select on public.departments for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));
create policy departments_insert on public.departments for insert to authenticated
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));
create policy departments_update on public.departments for update to authenticated
  using (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()))
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));

create policy plus_select on public.plus for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));
create policy plus_insert on public.plus for insert to authenticated
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));
create policy plus_update on public.plus for update to authenticated
  using (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()))
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));

create policy plu_prices_select on public.plu_prices for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));
create policy plu_prices_insert on public.plu_prices for insert to authenticated
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));
create policy plu_prices_update on public.plu_prices for update to authenticated
  using (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()))
  with check (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));
create policy plu_prices_delete on public.plu_prices for delete to authenticated
  using (app.has_role(business_id, array['owner', 'admin']) or (select app.is_platform_admin()));

-- import_plus: bulk upsert of back-office PluImportRow[] (core camelCase). SECURITY INVOKER: RLS applies.
-- Any invalid row raises import_row_invalid:<index>:<reason> and the whole call rolls back.
-- Reasons: code_invalid, code_duplicate, name_missing, department_unknown, tax_class_invalid,
-- flag_invalid (scPwdEligible/openPrice not boolean), prices_invalid, price_required.
create function public.import_plus(p_business uuid, p_rows jsonb) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  r jsonb;
  idx int := 0;
  n int;
  v_code text;
  v_name text;
  v_name_alt text;
  v_dept_code text;
  v_dept uuid;
  v_tax text;
  v_sc boolean;
  v_open boolean;
  v_prices jsonb;
  v_plu uuid;
  v_inserted int := 0;
  v_updated int := 0;
  seen text[] := '{}';
  i int;
  el jsonb;
begin
  if not (app.has_role(p_business, array['owner', 'admin']) or (select app.is_platform_admin())) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'import_rows_invalid' using errcode = 'P0001';
  end if;
  n := jsonb_array_length(p_rows);
  if n > 5000 then
    raise exception 'batch_too_large' using errcode = 'P0001';
  end if;

  for r in select value from jsonb_array_elements(p_rows) loop
    -- code
    if jsonb_typeof(r -> 'code') is distinct from 'string' or (r ->> 'code') !~ '^[0-9A-Za-z-]{1,20}$' then
      raise exception 'import_row_invalid:%:code_invalid', idx using errcode = 'P0001';
    end if;
    v_code := r ->> 'code';
    if v_code = any (seen) then
      raise exception 'import_row_invalid:%:code_duplicate', idx using errcode = 'P0001';
    end if;
    seen := seen || v_code;

    -- name
    if jsonb_typeof(r -> 'name') is distinct from 'string' or btrim(r ->> 'name') = '' then
      raise exception 'import_row_invalid:%:name_missing', idx using errcode = 'P0001';
    end if;
    v_name := r ->> 'name';
    v_name_alt := case when jsonb_typeof(r -> 'nameAlt') = 'string' then nullif(btrim(r ->> 'nameAlt'), '') end;

    -- department (by code, case-insensitive, within the business)
    v_dept := null;
    v_dept_code := case when jsonb_typeof(r -> 'departmentCode') = 'string' then r ->> 'departmentCode' end;
    if v_dept_code is not null then
      select d.id into v_dept from public.departments d
      where d.business_id = p_business and lower(d.code) = lower(v_dept_code)
      order by d.code limit 1;
      if v_dept is null then
        raise exception 'import_row_invalid:%:department_unknown', idx using errcode = 'P0001';
      end if;
    end if;

    -- tax class
    if r -> 'taxClass' is null or jsonb_typeof(r -> 'taxClass') = 'null' then
      v_tax := 'vatable';
    elsif jsonb_typeof(r -> 'taxClass') = 'string' and (r ->> 'taxClass') in ('vatable', 'vat-exempt', 'zero-rated') then
      v_tax := r ->> 'taxClass';
    else
      raise exception 'import_row_invalid:%:tax_class_invalid', idx using errcode = 'P0001';
    end if;

    -- flags
    if r -> 'scPwdEligible' is null or jsonb_typeof(r -> 'scPwdEligible') = 'null' then
      v_sc := true;
    elsif jsonb_typeof(r -> 'scPwdEligible') = 'boolean' then
      v_sc := (r ->> 'scPwdEligible')::boolean;
    else
      raise exception 'import_row_invalid:%:flag_invalid', idx using errcode = 'P0001';
    end if;
    if r -> 'openPrice' is null or jsonb_typeof(r -> 'openPrice') = 'null' then
      v_open := false;
    elsif jsonb_typeof(r -> 'openPrice') = 'boolean' then
      v_open := (r ->> 'openPrice')::boolean;
    else
      raise exception 'import_row_invalid:%:flag_invalid', idx using errcode = 'P0001';
    end if;

    -- prices: array of exactly 10, each null or a non-negative integer
    v_prices := r -> 'prices';
    if jsonb_typeof(v_prices) is distinct from 'array' or jsonb_array_length(v_prices) <> 10 then
      raise exception 'import_row_invalid:%:prices_invalid', idx using errcode = 'P0001';
    end if;
    for i in 0..9 loop
      el := v_prices -> i;
      if jsonb_typeof(el) <> 'null' and not (jsonb_typeof(el) = 'number' and el::text ~ '^[0-9]{1,15}$') then
        raise exception 'import_row_invalid:%:prices_invalid', idx using errcode = 'P0001';
      end if;
    end loop;
    if jsonb_typeof(v_prices -> 0) = 'null' and not v_open then
      raise exception 'import_row_invalid:%:price_required', idx using errcode = 'P0001';
    end if;

    -- upsert
    select p.id into v_plu from public.plus p where p.business_id = p_business and p.code = v_code;
    if v_plu is null then
      insert into public.plus (business_id, code, name, name_alt, department_id, tax_class, sc_pwd_eligible, open_price)
      values (p_business, v_code, v_name, v_name_alt, v_dept, v_tax, v_sc, v_open)
      returning id into v_plu;
      v_inserted := v_inserted + 1;
    else
      update public.plus set name = v_name, name_alt = v_name_alt, department_id = v_dept,
        tax_class = v_tax, sc_pwd_eligible = v_sc, open_price = v_open
      where id = v_plu;
      if not found then
        raise exception 'not_authorized' using errcode = '42501';
      end if;
      v_updated := v_updated + 1;
    end if;

    delete from public.plu_prices where plu_id = v_plu;
    insert into public.plu_prices (plu_id, business_id, level, price)
    select v_plu, p_business, (t.ord)::smallint, (t.value)::bigint
    from jsonb_array_elements_text(v_prices) with ordinality as t (value, ord)
    where t.value is not null;

    idx := idx + 1;
  end loop;

  return jsonb_build_object('inserted', v_inserted, 'updated', v_updated);
end
$$;
revoke execute on function public.import_plus(uuid, jsonb) from public, anon;
grant execute on function public.import_plus(uuid, jsonb) to authenticated;
