-- Master data version bumps and hub_masterdata() (core StoreMasterData).

-- ISO timestamp with the Asia/Manila offset, as core's validator expects.
create function app.manila_iso(ts timestamptz) returns text
language sql immutable set search_path = ''
as $$
  select to_char(ts at time zone 'Asia/Manila', 'YYYY-MM-DD"T"HH24:MI:SS.MS') || '+08:00'
$$;
revoke execute on function app.manila_iso(timestamptz) from public, anon;
grant execute on function app.manila_iso(timestamptz) to authenticated, service_role;

-- Statement-level bump for every table that feeds hub master data.
-- Transition tables differ per event, so there is one trigger per event; this one function reads
-- whichever transition tables exist for TG_OP.
create function app.bump_masterdata_version() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_table_name = 'platform_settings' then
    update public.businesses set masterdata_version = masterdata_version + 1;
    return null;
  end if;

  if tg_op = 'INSERT' then
    update public.businesses set masterdata_version = masterdata_version + 1
    where id in (select distinct (to_jsonb(r) ->> 'business_id')::uuid from new_rows r);
  elsif tg_op = 'DELETE' then
    update public.businesses set masterdata_version = masterdata_version + 1
    where id in (select distinct (to_jsonb(r) ->> 'business_id')::uuid from old_rows r);
  else
    update public.businesses set masterdata_version = masterdata_version + 1
    where id in (
      select (to_jsonb(r) ->> 'business_id')::uuid from new_rows r
      union
      select (to_jsonb(r) ->> 'business_id')::uuid from old_rows r
    );
  end if;
  return null;
end
$$;
revoke execute on function app.bump_masterdata_version() from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array[
    'stores', 'printers', 'tills', 'tax_settings', 'sales_categories', 'tender_types',
    'void_reasons', 'departments', 'plus', 'plu_prices', 'staff', 'till_pairing_codes',
    'platform_settings'
  ] loop
    execute format(
      'create trigger %I after insert on public.%I referencing new table as new_rows
         for each statement execute function app.bump_masterdata_version()',
      t || '_md_bump_ins', t);
    execute format(
      'create trigger %I after update on public.%I referencing old table as old_rows new table as new_rows
         for each statement execute function app.bump_masterdata_version()',
      t || '_md_bump_upd', t);
    execute format(
      'create trigger %I after delete on public.%I referencing old table as old_rows
         for each statement execute function app.bump_masterdata_version()',
      t || '_md_bump_del', t);
  end loop;
end
$$;

-- businesses: bump only when something other than masterdata_version / updated_at changed
-- (row-level, so the bump above, which only touches masterdata_version, cannot recurse).
create function app.businesses_bump_masterdata() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if (to_jsonb(new) - 'masterdata_version' - 'updated_at')
       is distinct from (to_jsonb(old) - 'masterdata_version' - 'updated_at') then
    new.masterdata_version = old.masterdata_version + 1;
  end if;
  return new;
end
$$;
revoke execute on function app.businesses_bump_masterdata() from public, anon, authenticated;
create trigger businesses_md_bump before update on public.businesses
  for each row execute function app.businesses_bump_masterdata();

-- The hub's whole store configuration, in core's StoreMasterData shape.
create function public.hub_masterdata(p_known_version bigint default 0) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_store uuid := app.hub_store_id();
  v_biz uuid := app.hub_business_id();
  v_version bigint;
  v_result jsonb;
begin
  if v_store is null or v_biz is null or not exists (
    select 1 from public.stores s where s.id = v_store and s.business_id = v_biz
  ) then
    raise exception 'not_a_hub' using errcode = '42501';
  end if;

  select masterdata_version into v_version from public.businesses where id = v_biz;
  if v_version is null then
    raise exception 'not_a_hub' using errcode = '42501';
  end if;
  if p_known_version = v_version then
    return jsonb_build_object('unchanged', true, 'version', v_version);
  end if;

  if not exists (select 1 from public.platform_settings) then
    raise exception 'supplier_not_configured' using errcode = 'P0001';
  end if;

  select jsonb_build_object(
    'version', v_version,
    'issuedAt', app.manila_iso(now()),
    'business', (
      select jsonb_build_object(
        'id', b.id, 'registeredName', b.registered_name, 'tradeName', b.trade_name, 'tin', b.tin,
        'headOfficeBranchCode', b.head_office_branch_code,
        'registeredAddress', b.registered_address, 'vatRegistered', b.vat_registered)
      from public.businesses b where b.id = v_biz),
    'supplier', (
      select jsonb_build_object(
        'name', p.supplier_name, 'address', p.supplier_address, 'tin', p.supplier_tin,
        'accreditationNo', p.accreditation_no,
        'accreditationIssuedOn', to_char(p.accreditation_issued_on, 'YYYY-MM-DD'),
        'accreditationValidUntil', to_char(p.accreditation_valid_until, 'YYYY-MM-DD'))
      from public.platform_settings p limit 1),
    'store', (
      select jsonb_build_object(
        'id', s.id, 'name', s.name, 'address', s.address, 'branchCode', s.branch_code,
        'businessDayCutoff', to_char(s.business_day_cutoff, 'HH24:MI'),
        'receiptFooterLines', to_jsonb(s.receipt_footer_lines))
      from public.stores s where s.id = v_store),
    'tills', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'storeId', t.store_id, 'name', t.name, 'min', t.min,
        'machineSerialNo', t.machine_serial_no, 'ptuNo', t.ptu_no,
        'ptuIssuedOn', to_char(t.ptu_issued_on, 'YYYY-MM-DD'),
        'invoiceSerialWidth', t.invoice_serial_width,
        'receiptPrinterId', t.receipt_printer_id, 'active', t.active)
        order by t.name, t.id)
      from public.tills t where t.store_id = v_store), '[]'::jsonb),
    'printers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'host', p.host, 'port', p.port, 'width', p.width)
        order by p.name, p.id)
      from public.printers p
      where p.store_id = v_store
        and (p.active or exists (
          select 1 from public.tills t where t.store_id = v_store and t.receipt_printer_id = p.id))
    ), '[]'::jsonb),
    'tillPairing', coalesce((
      select jsonb_agg(jsonb_build_object(
        'tillId', c.till_id, 'codeHash', c.code_hash, 'expiresAt', app.manila_iso(c.expires_at))
        order by c.till_id)
      from public.till_pairing_codes c
      where c.store_id = v_store and c.expires_at > now()), '[]'::jsonb),
    'taxSettings', (
      select jsonb_build_object(
        'vatRateBp', x.vat_rate_bp, 'scDiscountBp', x.sc_discount_bp,
        'pwdDiscountBp', x.pwd_discount_bp, 'rounding', x.rounding)
      from public.tax_settings x where x.business_id = v_biz),
    'salesCategories', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name, 'priceLevel', c.price_level,
        'taxClassOverride', c.tax_class_override, 'serviceChargeBp', c.service_charge_bp,
        'sortOrder', c.sort_order, 'active', c.active)
        order by c.sort_order, c.name, c.id)
      from public.sales_categories c where c.business_id = v_biz), '[]'::jsonb),
    'departments', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'code', d.code, 'name', d.name)
        order by d.code, d.id)
      from public.departments d where d.business_id = v_biz), '[]'::jsonb),
    'plus', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'code', p.code, 'name', p.name, 'nameAlt', p.name_alt,
        'departmentId', p.department_id,
        'prices', (
          select jsonb_agg(pp.price order by lv.level)
          from generate_series(1, 10) as lv (level)
          left join public.plu_prices pp on pp.plu_id = p.id and pp.level = lv.level),
        'taxClass', p.tax_class, 'openPrice', p.open_price,
        'scPwdEligible', p.sc_pwd_eligible, 'active', p.active)
        order by p.code, p.id)
      from public.plus p where p.business_id = v_biz), '[]'::jsonb),
    'tenderTypes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'code', t.code, 'name', t.name, 'kind', t.kind,
        'opensDrawer', t.opens_drawer, 'allowsChange', t.allows_change,
        'requiresReference', t.requires_reference, 'active', t.active)
        order by t.code, t.id)
      from public.tender_types t where t.business_id = v_biz), '[]'::jsonb),
    'voidReasons', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'code', r.code, 'label', r.label, 'kind', r.kind, 'active', r.active)
        order by r.kind, r.code, r.id)
      from public.void_reasons r where r.business_id = v_biz), '[]'::jsonb),
    'users', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', u.id, 'employeeNo', u.employee_no, 'name', u.name, 'role', u.role,
        'pinHash', u.pin_hash, 'active', u.active)
        order by u.employee_no, u.id)
      from public.staff u
      where u.business_id = v_biz
        and (cardinality(u.store_ids) = 0 or v_store = any (u.store_ids))), '[]'::jsonb)
  ) into v_result;

  return v_result;
end
$$;
revoke execute on function public.hub_masterdata(bigint) from public, anon;
grant execute on function public.hub_masterdata(bigint) to authenticated;
