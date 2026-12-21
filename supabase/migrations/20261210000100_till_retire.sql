-- Retiring a till (round 8 #1): active -> retiring -> retired, with no invoice ever lost.
--
-- * tills.status is the source of truth; tills.active becomes derived (status <> 'retired'), so a retiring
--   till still looks active to pairing codes, hub master data and the till_count of daily_sales.
-- * A till retires itself by journaling the terminal event `till.retired`; hub_push_events completes the
--   retirement once the cloud holds the chain from seq 1 through that event (app.complete_till_retire).
-- * Support can force-retire a dead or stolen till (platform admin only) and reopen an override.
-- * Every transition is audited in till_status_events (append-only, even for the owner).
-- * Hubs report what has not arrived yet (hub_report_tills); the back office reads till_sync_overview.

-- 1. tills.status and the retire columns ------------------------------------------------------------
alter table public.tills
  add column status text not null default 'active' check (status in ('active', 'retiring', 'retired')),
  add column retiring_since timestamptz,
  add column retired_at timestamptz,
  add column retired_by text check (retired_by in ('till', 'override')),
  add column retired_final_seq bigint check (retired_final_seq > 0),
  add constraint tills_retired_columns_check check (
    (status = 'retired') = (retired_at is not null and retired_by is not null)
    and (status <> 'active' or retiring_since is null)
  );

-- An inactive till cannot prove it sent everything, so it becomes "retiring", not "retired".
update public.tills set status = 'retiring', retiring_since = now() where not active;

-- daily_sales reads tills.active (till_count): keep its definition, drop it around the column swap.
do $$
declare
  v_def text := pg_get_viewdef('public.daily_sales'::regclass, true);
begin
  drop view public.daily_sales;
  alter table public.tills drop column active;
  alter table public.tills add column active boolean not null generated always as (status <> 'retired') stored;
  execute 'create view public.daily_sales with (security_invoker = true) as ' || v_def;
end
$$;
grant select on public.daily_sales to authenticated, service_role;

-- API roles may not write status / active / the retire columns: those change only through the RPCs below.
revoke insert, update on public.tills from authenticated;
grant insert (id, business_id, store_id, name, min, machine_serial_no, ptu_no, ptu_issued_on,
  invoice_serial_width, receipt_printer_id) on public.tills to authenticated;
grant update (name, min, machine_serial_no, ptu_no, ptu_issued_on, invoice_serial_width,
  receipt_printer_id) on public.tills to authenticated;

-- 2. journal_events accepts the terminal event --------------------------------------------------------
alter table public.journal_events drop constraint journal_events_type_check;
alter table public.journal_events add constraint journal_events_type_check check (type in (
  'till.initialized', 'shift.opened', 'shift.closed', 'sale.completed', 'line.voided',
  'invoice.voided', 'refund.issued', 'document.reprinted', 'drawer.opened', 'print.result',
  'training.started', 'training.ended', 'reading.x', 'reading.z', 'till.retired'));
create index journal_events_till_retired_idx on public.journal_events (till_id) where type = 'till.retired';

-- 3. Audit trail ------------------------------------------------------------------------------------
create table public.till_status_events (
  id uuid primary key default gen_random_uuid(),
  till_id uuid not null references public.tills (id) on delete restrict,
  business_id uuid not null references public.businesses (id) on delete restrict,
  store_id uuid not null references public.stores (id) on delete restrict,
  from_status text not null check (from_status in ('active', 'retiring', 'retired')),
  to_status text not null check (to_status in ('active', 'retiring', 'retired')),
  reason text,
  actor_id uuid,
  actor_kind text not null check (actor_kind in ('member', 'platform_admin', 'till')),
  cloud_contiguous_seq bigint,
  reported_head_seq bigint,
  at timestamptz not null default now()
);
create index till_status_events_till_id_idx on public.till_status_events (till_id, at);
create index till_status_events_business_id_idx on public.till_status_events (business_id);
create index till_status_events_store_id_idx on public.till_status_events (store_id);

-- Append-only, even for the table owner.
create function app.till_status_events_append_only() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'till_status_events_append_only' using errcode = 'P0001';
end
$$;
revoke execute on function app.till_status_events_append_only() from public, anon, authenticated;
create trigger till_status_events_no_update_delete before update or delete on public.till_status_events
  for each row execute function app.till_status_events_append_only();
create trigger till_status_events_no_truncate before truncate on public.till_status_events
  for each statement execute function app.till_status_events_append_only();

alter table public.till_status_events enable row level security;
revoke all on public.till_status_events from public, anon, authenticated, service_role;
grant select on public.till_status_events to authenticated;
create policy till_status_events_select on public.till_status_events for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));

-- 4. What the hub last told us about each till -------------------------------------------------------
create table public.till_sync_reports (
  till_id uuid primary key references public.tills (id) on delete restrict,
  business_id uuid not null references public.businesses (id) on delete restrict,
  store_id uuid not null references public.stores (id) on delete restrict,
  hub_contiguous_seq bigint not null check (hub_contiguous_seq >= 0),
  head_seq bigint check (head_seq >= 0),
  unsent_sales int check (unsent_sales >= 0),
  last_seen_at timestamptz,
  reported_at timestamptz not null default now()
);
create index till_sync_reports_business_id_idx on public.till_sync_reports (business_id);
create index till_sync_reports_store_id_idx on public.till_sync_reports (store_id);

alter table public.till_sync_reports enable row level security;
revoke all on public.till_sync_reports from public, anon, authenticated;
grant select on public.till_sync_reports to authenticated;
create policy till_sync_reports_select on public.till_sync_reports for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));

-- 5. Internal helpers ---------------------------------------------------------------------------------
-- Same logic as hub_till_cursors: the first seq that has no successor, 0 when seq 1 is missing.
create function app.till_cloud_contiguous(p_till uuid) returns bigint
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select min(e.seq) from public.journal_events e
    where e.till_id = p_till
      and exists (select 1 from public.journal_events f where f.till_id = p_till and f.seq = 1)
      and not exists (select 1 from public.journal_events g where g.till_id = p_till and g.seq = e.seq + 1)
  ), 0)
$$;

create function app.log_till_status(p_till public.tills, p_to text, p_reason text, p_actor_kind text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.till_status_events (till_id, business_id, store_id, from_status, to_status, reason,
    actor_id, actor_kind, cloud_contiguous_seq, reported_head_seq)
  values (p_till.id, p_till.business_id, p_till.store_id, p_till.status, p_to, p_reason,
    case when p_actor_kind = 'till' then null else (select auth.uid()) end, p_actor_kind,
    app.till_cloud_contiguous(p_till.id),
    (select r.head_seq from public.till_sync_reports r where r.till_id = p_till.id));
end
$$;

-- Completes a till's retirement when its chain is sealed: a till.retired event exists at seq F and the cloud
-- holds every seq 1..F. Applies from 'active' or 'retiring' (a sealed chain can never record again, even if
-- the till was put back to active meanwhile). Idempotent, and a no-op in every other state.
--
-- hub_push_events is security invoker (it runs as the hub), so the hub's role must be able to call this
-- definer helper. It is therefore granted to authenticated. That is safe because it takes no authority from
-- the caller: it only performs the one transition that the journal itself proves (a sealed, complete chain),
-- whoever asks, and does nothing otherwise. The app schema is not exposed over the API.
create function app.complete_till_retire(p_till uuid) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tills%rowtype;
  v_final bigint;
begin
  select min(e.seq) into v_final from public.journal_events e where e.till_id = p_till and e.type = 'till.retired';
  if v_final is null then
    return false;
  end if;
  if (select count(*) from public.journal_events e where e.till_id = p_till and e.seq <= v_final) <> v_final then
    return false;
  end if;
  select * into t from public.tills where id = p_till for update;
  if not found or t.status = 'retired' then
    return false;
  end if;
  perform app.log_till_status(t, 'retired', 'till sealed its journal (till.retired)', 'till');
  update public.tills
    set status = 'retired', retired_by = 'till', retired_at = now(), retired_final_seq = v_final,
        retiring_since = coalesce(t.retiring_since, now())
    where id = p_till;
  return true;
end
$$;

revoke execute on function app.till_cloud_contiguous(uuid), app.log_till_status(public.tills, text, text, text)
  from public, anon, authenticated;
revoke execute on function app.complete_till_retire(uuid) from public, anon;
grant execute on function app.complete_till_retire(uuid) to authenticated, service_role;

-- 6. Back office RPCs ---------------------------------------------------------------------------------
create function public.retire_till(p_till uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tills%rowtype;
  v_member boolean;
begin
  select * into t from public.tills where id = p_till for update;
  if not found then
    raise exception 'till_not_found' using errcode = 'P0002';
  end if;
  v_member := app.has_role(t.business_id, array['owner', 'admin']);
  if not (v_member or app.is_platform_admin()) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if t.status <> 'active' then
    raise exception 'till_not_active' using errcode = 'P0001';
  end if;
  perform app.log_till_status(t, 'retiring', null, case when v_member then 'member' else 'platform_admin' end);
  update public.tills set status = 'retiring', retiring_since = now() where id = p_till;
end
$$;

create function public.cancel_till_retire(p_till uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tills%rowtype;
  v_member boolean;
begin
  select * into t from public.tills where id = p_till for update;
  if not found then
    raise exception 'till_not_found' using errcode = 'P0002';
  end if;
  v_member := app.has_role(t.business_id, array['owner', 'admin']);
  if not (v_member or app.is_platform_admin()) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if exists (select 1 from public.journal_events e where e.till_id = p_till and e.type = 'till.retired') then
    raise exception 'till_sealed' using errcode = 'P0001';
  end if;
  if t.status <> 'retiring' then
    raise exception 'till_not_retiring' using errcode = 'P0001';
  end if;
  perform app.log_till_status(t, 'active', null, case when v_member then 'member' else 'platform_admin' end);
  update public.tills set status = 'active', retiring_since = null where id = p_till;
end
$$;

create function public.support_force_retire_till(p_till uuid, p_reason text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tills%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if not app.is_platform_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select * into t from public.tills where id = p_till for update;
  if not found then
    raise exception 'till_not_found' using errcode = 'P0002';
  end if;
  if char_length(v_reason) < 10 then
    raise exception 'reason_required' using errcode = 'P0001';
  end if;
  if t.status <> 'retiring' then
    raise exception 'till_not_retiring' using errcode = 'P0001';
  end if;
  perform app.log_till_status(t, 'retired', v_reason, 'platform_admin');
  update public.tills
    set status = 'retired', retired_by = 'override', retired_at = now(), retired_final_seq = null
    where id = p_till;
end
$$;

create function public.support_reopen_till(p_till uuid, p_reason text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tills%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if not app.is_platform_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select * into t from public.tills where id = p_till for update;
  if not found then
    raise exception 'till_not_found' using errcode = 'P0002';
  end if;
  if char_length(v_reason) < 10 then
    raise exception 'reason_required' using errcode = 'P0001';
  end if;
  if t.status <> 'retired' then
    raise exception 'till_not_retired' using errcode = 'P0001';
  end if;
  if t.retired_by = 'till'
     or exists (select 1 from public.journal_events e where e.till_id = p_till and e.type = 'till.retired') then
    raise exception 'till_sealed' using errcode = 'P0001';
  end if;
  perform app.log_till_status(t, 'retiring', v_reason, 'platform_admin');
  update public.tills
    set status = 'retiring', retiring_since = now(), retired_at = null, retired_by = null, retired_final_seq = null
    where id = p_till;
end
$$;

-- 7. Hub report and the back office overview --------------------------------------------------------------
-- [{ tillId, hubContiguousSeq, headSeq, unsentSales, lastSeenAt }]; headSeq, unsentSales and lastSeenAt may be
-- null when the hub has never heard from the till. Tills outside the hub's store are ignored.
create function public.hub_report_tills(p_reports jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_iso constant text := '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$';
  c_int constant text := '^(0|[1-9][0-9]{0,15})$';
  v_store uuid := app.hub_store_id();
  v_biz uuid := app.hub_business_id();
  r jsonb;
  v_till uuid;
  v_saved int := 0;
  v_ignored int := 0;
begin
  if v_store is null or v_biz is null then
    raise exception 'not_a_hub' using errcode = '42501';
  end if;
  if p_reports is null or jsonb_typeof(p_reports) <> 'array' then
    raise exception 'invalid_report' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_reports) > 200 then
    raise exception 'batch_too_large' using errcode = 'P0001';
  end if;

  for r in select value from jsonb_array_elements(p_reports) loop
    if jsonb_typeof(r) is distinct from 'object'
       or jsonb_typeof(r -> 'tillId') is distinct from 'string' or (r ->> 'tillId') !~ c_uuid
       or jsonb_typeof(r -> 'hubContiguousSeq') is distinct from 'number' or (r ->> 'hubContiguousSeq') !~ c_int
       or (coalesce(jsonb_typeof(r -> 'headSeq'), 'null') <> 'null'
           and (jsonb_typeof(r -> 'headSeq') <> 'number' or (r ->> 'headSeq') !~ c_int))
       or (coalesce(jsonb_typeof(r -> 'unsentSales'), 'null') <> 'null'
           and (jsonb_typeof(r -> 'unsentSales') <> 'number' or (r ->> 'unsentSales') !~ '^(0|[1-9][0-9]{0,8})$'))
       or (coalesce(jsonb_typeof(r -> 'lastSeenAt'), 'null') <> 'null'
           and (jsonb_typeof(r -> 'lastSeenAt') <> 'string' or (r ->> 'lastSeenAt') !~ c_iso)) then
      raise exception 'invalid_report' using errcode = 'P0001';
    end if;
    v_till := (r ->> 'tillId')::uuid;
    if not app.hub_owns_till(v_till) then
      v_ignored := v_ignored + 1;
      continue;
    end if;
    insert into public.till_sync_reports (till_id, business_id, store_id, hub_contiguous_seq, head_seq,
      unsent_sales, last_seen_at, reported_at)
    values (v_till, v_biz, v_store, (r ->> 'hubContiguousSeq')::bigint, (r ->> 'headSeq')::bigint,
      (r ->> 'unsentSales')::int, (r ->> 'lastSeenAt')::timestamptz, now())
    on conflict (till_id) do update
      set hub_contiguous_seq = excluded.hub_contiguous_seq, head_seq = excluded.head_seq,
          unsent_sales = excluded.unsent_sales, last_seen_at = excluded.last_seen_at,
          reported_at = excluded.reported_at;
    v_saved := v_saved + 1;
  end loop;
  return jsonb_build_object('saved', v_saved, 'ignored', v_ignored);
end
$$;

create function public.till_sync_overview(p_store uuid)
returns table (
  till_id uuid, name text, status text, retiring_since timestamptz, retired_at timestamptz, retired_by text,
  cloud_contiguous_seq bigint, hub_contiguous_seq bigint, reported_head_seq bigint, unsent_sales int,
  last_seen_at timestamptz, sealed boolean, waiting_records bigint)
language sql stable security definer set search_path = ''
as $$
  select t.id, t.name, t.status, t.retiring_since, t.retired_at, t.retired_by,
    c.seq, r.hub_contiguous_seq, r.head_seq, r.unsent_sales, r.last_seen_at,
    exists (select 1 from public.journal_events e where e.till_id = t.id and e.type = 'till.retired'),
    greatest(0, greatest(coalesce(r.head_seq, 0), coalesce(r.hub_contiguous_seq, 0)) - c.seq)::bigint
  from public.tills t
  cross join lateral (select app.till_cloud_contiguous(t.id) as seq) c
  left join public.till_sync_reports r on r.till_id = t.id
  where t.store_id = p_store
    and (t.business_id in (select app.my_business_ids()) or (select app.is_platform_admin()))
  order by t.name, t.id
$$;

revoke execute on function public.retire_till(uuid), public.cancel_till_retire(uuid),
  public.support_force_retire_till(uuid, text), public.support_reopen_till(uuid, text),
  public.hub_report_tills(jsonb), public.till_sync_overview(uuid) from public, anon;
grant execute on function public.retire_till(uuid), public.cancel_till_retire(uuid),
  public.support_force_retire_till(uuid, text), public.support_reopen_till(uuid, text),
  public.hub_report_tills(jsonb), public.till_sync_overview(uuid) to authenticated;

-- 8. hub_masterdata emits each till's status ---------------------------------------------------------------
create or replace function public.hub_masterdata(p_known_version bigint default 0) returns jsonb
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
        'receiptPrinterId', t.receipt_printer_id, 'active', t.active, 'status', t.status)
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

-- 9. hub_push_events: till.retired, nothing after it, automatic completion ------------------------------------
create or replace function public.hub_push_events(p_events jsonb) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  c_genesis constant text := repeat('0', 64);
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_iso constant text := '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$';
  c_types constant text[] := array['till.initialized', 'shift.opened', 'shift.closed', 'sale.completed',
    'line.voided', 'invoice.voided', 'refund.issued', 'document.reprinted', 'drawer.opened',
    'print.result', 'training.started', 'training.ended', 'reading.x', 'reading.z', 'till.retired'];
  v_store uuid := app.hub_store_id();
  v_biz uuid := app.hub_business_id();
  v_out jsonb := '[]'::jsonb;
  e jsonb;
  v_id text;
  v_status text;
  v_reason text;
  v_seq bigint;
  v_till uuid;
  v_prev text;
  k text;
  v_touched uuid[] := '{}';
  v_t uuid;
begin
  if v_store is null then
    raise exception 'not_a_hub' using errcode = '42501';
  end if;
  if p_events is null or jsonb_typeof(p_events) <> 'array' then
    raise exception 'invalid_batch' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_events) > 500 then
    raise exception 'batch_too_large' using errcode = 'P0001';
  end if;

  for e in select value from jsonb_array_elements(p_events) loop
    v_status := 'accepted';
    v_reason := null;
    v_id := case when jsonb_typeof(e) = 'object' then e ->> 'eventId' end;
    begin
      <<check_event>>
      loop
        -- 1. shape
        if jsonb_typeof(e) <> 'object' then
          v_status := 'rejected'; v_reason := 'invalid'; exit check_event;
        end if;
        foreach k in array array['eventId', 'businessId', 'storeId', 'tillId', 'actorId'] loop
          if jsonb_typeof(e -> k) is distinct from 'string' or (e ->> k) !~ c_uuid then
            v_status := 'rejected'; v_reason := 'invalid'; exit check_event;
          end if;
        end loop;
        if jsonb_typeof(e -> 'type') is distinct from 'string' or not ((e ->> 'type') = any (c_types))
           or e -> 'schemaVersion' is distinct from '1'::jsonb
           or jsonb_typeof(e -> 'seq') is distinct from 'number' or (e ->> 'seq') !~ '^[1-9][0-9]{0,15}$'
           or jsonb_typeof(e -> 'occurredAt') is distinct from 'string' or (e ->> 'occurredAt') !~ c_iso
           or jsonb_typeof(e -> 'businessDate') is distinct from 'string' or (e ->> 'businessDate') !~ '^\d{4}-\d{2}-\d{2}$'
           or jsonb_typeof(e -> 'training') is distinct from 'boolean'
           or jsonb_typeof(e -> 'payload') is distinct from 'object'
           or jsonb_typeof(e -> 'prevHash') is distinct from 'string' or (e ->> 'prevHash') !~ '^[0-9a-f]{64}$'
           or jsonb_typeof(e -> 'hash') is distinct from 'string' or (e ->> 'hash') !~ '^[0-9a-f]{64}$' then
          v_status := 'rejected'; v_reason := 'invalid'; exit check_event;
        end if;
        v_seq := (e ->> 'seq')::bigint;
        v_till := (e ->> 'tillId')::uuid;

        -- 2. store / business must match the hub's JWT
        if (e ->> 'storeId')::uuid <> v_store or (e ->> 'businessId')::uuid <> v_biz then
          v_status := 'rejected'; v_reason := 'wrong_store'; exit check_event;
        end if;
        -- 3. till ownership
        case app.hub_till_status(v_till)
          when 'missing' then v_status := 'rejected'; v_reason := 'unknown_till'; exit check_event;
          when 'elsewhere' then v_status := 'rejected'; v_reason := 'wrong_store'; exit check_event;
          else null;
        end case;

        -- 4. same event id
        select j.hash into v_prev from public.journal_events j where j.event_id = (e ->> 'eventId')::uuid;
        if found then
          v_status := case when v_prev = e ->> 'hash' then 'duplicate' else 'conflict' end;
          exit check_event;
        end if;
        -- 5. same (till, seq) under another id
        if exists (select 1 from public.journal_events j where j.till_id = v_till and j.seq = v_seq) then
          v_status := 'conflict'; exit check_event;
        end if;
        -- 5b. nothing may follow the till's terminal event, and the terminal event cannot be slotted in
        -- before records the cloud already holds
        if exists (select 1 from public.journal_events j
                   where j.till_id = v_till and j.type = 'till.retired' and j.seq < v_seq)
           or ((e ->> 'type') = 'till.retired'
               and exists (select 1 from public.journal_events j where j.till_id = v_till and j.seq > v_seq)) then
          v_status := 'rejected'; v_reason := 'till_retired'; exit check_event;
        end if;
        -- 6. chain
        if (v_seq = 1) <> ((e ->> 'prevHash') = c_genesis) then
          v_status := 'rejected'; v_reason := 'chain_break'; exit check_event;
        end if;
        select j.hash into v_prev from public.journal_events j where j.till_id = v_till and j.seq = v_seq - 1;
        if found and v_prev <> e ->> 'prevHash' then
          v_status := 'rejected'; v_reason := 'chain_break'; exit check_event;
        end if;

        insert into public.journal_events (event_id, business_id, store_id, till_id, seq, type,
          schema_version, occurred_at, occurred_at_raw, business_date, actor_id, training, payload,
          prev_hash, hash)
        values ((e ->> 'eventId')::uuid, (e ->> 'businessId')::uuid, (e ->> 'storeId')::uuid, v_till,
          v_seq, e ->> 'type', 1, (e ->> 'occurredAt')::timestamptz, e ->> 'occurredAt',
          (e ->> 'businessDate')::date, (e ->> 'actorId')::uuid, (e ->> 'training')::boolean,
          e -> 'payload', e ->> 'prevHash', e ->> 'hash');
        v_touched := v_touched || v_till;
        exit check_event;
      end loop;
    exception
      when unique_violation then
        v_status := 'conflict'; v_reason := null;
      when others then
        v_status := 'rejected'; v_reason := 'invalid';
    end;
    v_out := v_out || jsonb_build_array(jsonb_strip_nulls(
      jsonb_build_object('eventId', v_id, 'status', v_status, 'reason', v_reason)));
  end loop;
  -- Complete retirements the journal now proves (a no-op unless the till sealed itself and the cloud holds its
  -- whole chain). A failure here must never undo accepted events, so it is contained.
  foreach v_t in array (select coalesce(array_agg(distinct x), '{}') from unnest(v_touched) x) loop
    begin
      perform app.complete_till_retire(v_t);
    exception when others then
      raise warning 'complete_till_retire failed for %: %', v_t, sqlerrm;
    end;
  end loop;
  return v_out;
end
$$;
