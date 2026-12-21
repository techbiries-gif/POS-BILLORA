-- Cross-tenant matrix: two fully populated businesses (A and B, two stores each). As owner of A and as
-- hub A1 we assert that nothing of B (and, for the hub, nothing of store A2) is visible, and that every
-- write attempt against B (insert / update / delete / privilege escalation) fails or changes nothing.
-- Every check is one numbered pgTAP assertion; the plan is computed from the generated check list.
begin;

create function tests.zpayload(p_till uuid, p_date text, p_z int) returns jsonb language sql as $$
  select jsonb_build_object('reading', jsonb_build_object(
    'tillId', p_till, 'businessDate', p_date, 'zCounter', p_z, 'gtResetCounter', 0,
    'oldGrandTotal', 0, 'newGrandTotal', 100000,
    'totals', jsonb_build_object('grossSales', 100000, 'scPwdVatRemoved', 0, 'scDiscount', 0,
      'pwdDiscount', 0, 'voidAmount', 0, 'refundAmount', 0, 'serviceCharge', 0, 'serviceChargeVat', 0,
      'netSales', 99900, 'vatableSales', 80000, 'vatAmount', 8000, 'vatExemptSales', 0,
      'zeroRatedSales', 0, 'firstInvoice', 'INV-0000000001', 'lastInvoice', 'INV-0000000009')))
$$;

create function tests.jins(p_till uuid, p_biz uuid, p_store uuid, p_seq int, p_type text,
  p_payload jsonb) returns uuid language plpgsql as $$
declare v uuid := gen_random_uuid();
begin
  insert into public.journal_events (event_id, business_id, store_id, till_id, seq, type, schema_version,
    occurred_at, occurred_at_raw, business_date, actor_id, training, payload, prev_hash, hash)
  values (v, p_biz, p_store, p_till, p_seq, p_type, 1, '2026-12-05T12:00:00+08:00',
    '2026-12-05T12:00:00.000+08:00', '2026-12-05', gen_random_uuid(), false, p_payload,
    case when p_seq = 1 then repeat('0', 64) else repeat('b', 64) end, repeat('a', 64));
  return v;
end $$;

-- Seed one fully populated business: 2 stores, a till + printer + hub per store, catalog, staff, journal.
create function tests.seed_business(p_biz uuid, p_tag text, p_owner uuid, p_s1 uuid, p_s2 uuid,
  p_t1 uuid, p_t2 uuid, p_plu uuid, p_h1 uuid, p_h2 uuid, p_hu1 uuid, p_hu2 uuid) returns void
language plpgsql as $$
begin
  insert into public.businesses (id, registered_name, tin, registered_address, vat_registered)
  values (p_biz, 'Biz ' || p_tag, case when p_tag = 'A' then '111111111' else '222222222' end, 'Addr', true);
  insert into public.memberships (business_id, user_id, role) values (p_biz, p_owner, 'owner');
  insert into public.tax_settings (business_id) values (p_biz);
  insert into public.stores (id, business_id, name, address, branch_code) values
    (p_s1, p_biz, p_tag || '1', 'x', '00001'), (p_s2, p_biz, p_tag || '2', 'x', '00002');
  insert into public.printers (business_id, store_id, name, host) values
    (p_biz, p_s1, 'pr1', '10.0.0.1'), (p_biz, p_s2, 'pr2', '10.0.0.2');
  insert into public.tills (id, business_id, store_id, name, min, machine_serial_no, ptu_no) values
    (p_t1, p_biz, p_s1, 'T1', 'MIN-' || p_tag || '1', 'SN' || p_tag || '1', 'PTU1'),
    (p_t2, p_biz, p_s2, 'T2', 'MIN-' || p_tag || '2', 'SN' || p_tag || '2', 'PTU2');
  insert into public.sales_categories (business_id, name) values (p_biz, 'Dine in');
  insert into public.tender_types (business_id, code, name, kind) values (p_biz, 'CASH', 'Cash', 'cash');
  insert into public.void_reasons (business_id, code, label, kind) values (p_biz, 'R1', 'Wrong item', 'line-void');
  insert into public.departments (business_id, code, name) values (p_biz, 'D1', 'Food');
  insert into public.plus (id, business_id, code, name) values (p_plu, p_biz, 'P1', 'Burger');
  insert into public.plu_prices (plu_id, business_id, level, price) values (p_plu, p_biz, 1, 15000);
  insert into public.staff (business_id, employee_no, name, role, store_ids) values
    (p_biz, 'E1', 'Cashier ' || p_tag, 'cashier', array[p_s1]), (p_biz, 'E2', 'Mgr ' || p_tag, 'manager', '{}');
  perform tests.jins(p_t1, p_biz, p_s1, 1, 'till.initialized', '{}'::jsonb);
  perform tests.jins(p_t1, p_biz, p_s1, 2, 'reading.z', tests.zpayload(p_t1, '2026-12-05', 1));
  perform tests.jins(p_t2, p_biz, p_s2, 1, 'till.initialized', '{}'::jsonb);
  perform tests.jins(p_t2, p_biz, p_s2, 2, 'reading.z', tests.zpayload(p_t2, '2026-12-05', 1));
  perform app.store_till_pairing_code(p_t1, 'ABCDE-FGH1' || (case when p_tag = 'A' then 'J' else 'K' end));
  perform app.store_till_pairing_code(p_t2, 'ABCDE-FGH2' || (case when p_tag = 'A' then 'J' else 'K' end));
  perform tests.ensure_hub(p_hu1, p_h1, p_s1, p_biz);
  perform tests.ensure_hub(p_hu2, p_h2, p_s2, p_biz);
  insert into public.hub_credentials_log (hub_id, store_id, action) values
    (p_h1, p_s1, 'claimed'), (p_h2, p_s2, 'claimed');
end $$;

select tests.create_user('ua@x') as ua \gset
select tests.create_user('ub@x') as ub \gset
select tests.create_user('ha1@x') as hua1 \gset
select tests.create_user('ha2@x') as hua2 \gset
select tests.create_user('hb1@x') as hub1 \gset
select tests.create_user('hb2@x') as hub2 \gset
select gen_random_uuid() as a \gset
select gen_random_uuid() as b \gset
select gen_random_uuid() as a1 \gset
select gen_random_uuid() as a2 \gset
select gen_random_uuid() as b1 \gset
select gen_random_uuid() as b2 \gset
select gen_random_uuid() as ta1 \gset
select gen_random_uuid() as ta2 \gset
select gen_random_uuid() as tb1 \gset
select gen_random_uuid() as tb2 \gset
select gen_random_uuid() as pa \gset
select gen_random_uuid() as pb \gset
select gen_random_uuid() as ha1 \gset
select gen_random_uuid() as ha2 \gset
select gen_random_uuid() as hb1 \gset
select gen_random_uuid() as hb2 \gset

select tests.seed_business(:'a', 'A', :'ua', :'a1', :'a2', :'ta1', :'ta2', :'pa', :'ha1', :'ha2', :'hua1', :'hua2');
select tests.seed_business(:'b', 'B', :'ub', :'b1', :'b2', :'tb1', :'tb2', :'pb', :'hb1', :'hb2', :'hub1', :'hub2');

-- Global (non-tenant) tables get a row too, so that "sees nothing" is meaningful.
insert into public.platform_settings (supplier_name, supplier_address, supplier_tin, accreditation_no,
  accreditation_issued_on) values ('Supplier', 'Addr', '333333333', 'ACC-1', '2026-01-01')
  on conflict (id) do nothing;
insert into public.hub_claim_attempts (ip) values ('10.1.1.1');
insert into public.hub_release_channels (channel, version, path, sha256, signature, min_helper_version)
  values ('stable', '1.0.0', 'hub/1.0.0.tgz', repeat('a', 64), 'sig', '1.0.0');

-- Scratch tables (usable by whichever role the checks run as; dropped with the rollback).
create temp table ids (k text primary key, id uuid not null);
insert into ids values ('A', :'a'), ('B', :'b'), ('A1', :'a1'), ('A2', :'a2'), ('B1', :'b1'), ('B2', :'b2'),
  ('TA1', :'ta1'), ('TB1', :'tb1'), ('PB', :'pb'), ('HA1', :'ha1'), ('HUA1', :'hua1'), ('UA', :'ua');

-- Relations in public that carry a business_id (businesses is keyed by id), computed as owner because
-- information_schema only shows what the current role may see.
create temp table rels (rel text, relkind "char", col text, has_store boolean);
insert into rels
select c.relname, c.relkind, a.attname,
  exists (select 1 from pg_attribute s where s.attrelid = c.oid and s.attname = 'store_id' and not s.attisdropped)
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
join pg_attribute a on a.attrelid = c.oid and not a.attisdropped
where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
  and (a.attname = 'business_id' or (c.relname = 'businesses' and a.attname = 'id'));

-- Row counts of B per relation, before any attacker acts.
create temp table snap (rel text primary key, n bigint);
do $$
declare r record; v bigint;
begin
  for r in select * from rels where relkind in ('r', 'p') loop
    execute format('select count(*) from public.%I where %I = (select id from ids where k = ''B'')', r.rel, r.col)
      into v;
    insert into snap values (r.rel, v);
  end loop;
end $$;

-- The generated checks. kind: count (visible rows = expect), unchanged, upd, upd_move, del, ins (must raise).
create temp table checks (ord serial primary key, kind text not null, actor text, rel text, col text,
  val text, expect bigint default 0, stmt text, descr text not null);

-- 1. Business scope: user A and hub A1 see zero rows of B in every table / view with a business_id.
insert into checks (kind, actor, rel, col, val, descr)
select 'count', ac.actor, r.rel, r.col, 'B', ac.actor || ' sees no B rows in ' || r.rel
from rels r cross join (values ('userA'), ('hubA1')) ac(actor) order by ac.actor, r.rel;
-- 2. Store scope: hub A1 sees nothing of store A2 in every relation with a store_id (and stores.id).
insert into checks (kind, actor, rel, col, val, descr)
select 'count', 'hubA1', r.rel, 'store_id', 'A2', 'hubA1 sees no A2 rows in ' || r.rel
from rels r where r.has_store order by r.rel;
insert into checks (kind, actor, rel, col, val, descr) values
  ('count', 'hubA1', 'stores', 'id', 'A2', 'hubA1 sees no stores row for A2'),
  ('count', 'userA', 'stores', 'id', 'B1', 'userA sees no stores row for B1'),
  ('count', 'userA', 'platform_admins', 'user_id', 'UA', 'userA is not listed as platform admin');
-- 3. Positive controls: the matrix is not vacuous.
insert into checks (kind, actor, rel, col, val, expect, descr) values
  ('count', 'userA', 'stores', 'business_id', 'A', 2, 'userA sees its 2 stores'),
  ('count', 'userA', 'z_readings', 'business_id', 'A', 2, 'userA sees its 2 z readings'),
  ('count', 'userA', 'journal_events', 'business_id', 'A', 4, 'userA sees its 4 journal events'),
  ('count', 'userA', 'staff', 'business_id', 'A', 2, 'userA sees its 2 staff'),
  ('count', 'userA', 'plus', 'business_id', 'A', 1, 'userA sees its PLU'),
  ('count', 'hubA1', 'journal_events', 'store_id', 'A1', 2, 'hubA1 sees its store journal'),
  ('count', 'hubA1', 'z_readings', 'store_id', 'A1', 1, 'hubA1 sees its store z reading'),
  ('count', 'hubA1', 'hubs', 'store_id', 'A1', 1, 'hubA1 sees its own hub row');

-- 4. Write attempts on every base table with a business_id: update / move / delete B rows.
insert into checks (kind, actor, rel, col, val, descr)
select w.kind, ac.actor, r.rel, r.col, 'B', ac.actor || ' ' || w.kind || ' on ' || r.rel || ' changes no B row'
from rels r cross join (values ('userA'), ('hubA1')) ac(actor)
cross join (values ('upd'), ('del')) w(kind)
where r.relkind in ('r', 'p')
order by ac.actor, w.kind, r.rel;
insert into checks (kind, actor, rel, col, val, descr)
select 'upd_move', 'userA', r.rel, r.col, 'B', 'userA cannot move an A row of ' || r.rel || ' into B'
from rels r where r.relkind in ('r', 'p') and r.col = 'business_id' order by r.rel;

-- 5. Inserts that name B (or a B store, or a store of another tenant) must raise.
create temp table ins_stmts (rel text, stmt text);
insert into ins_stmts values
  ('stores', format($$insert into public.stores (business_id, name, address, branch_code) values (%L, 'x', 'x', '99999')$$, :'b')),
  ('printers', format($$insert into public.printers (business_id, store_id, name, host) values (%L, %L, 'x', '10.9.9.9')$$, :'b', :'b1')),
  ('printers (A business, B store)', format($$insert into public.printers (business_id, store_id, name, host) values (%L, %L, 'x', '10.9.9.9')$$, :'a', :'b1')),
  ('tills', format($$insert into public.tills (business_id, store_id, name, min, machine_serial_no, ptu_no) values (%L, %L, 'x', 'MIN-X', 'SNX', 'PTUX')$$, :'b', :'b1')),
  ('tills (A business, B store)', format($$insert into public.tills (business_id, store_id, name, min, machine_serial_no, ptu_no) values (%L, %L, 'x', 'MIN-Y', 'SNY', 'PTUY')$$, :'a', :'b1')),
  ('sales_categories', format($$insert into public.sales_categories (business_id, name) values (%L, 'x')$$, :'b')),
  ('tender_types', format($$insert into public.tender_types (business_id, code, name, kind) values (%L, 'X', 'x', 'cash')$$, :'b')),
  ('void_reasons', format($$insert into public.void_reasons (business_id, code, label, kind) values (%L, 'X', 'x', 'refund')$$, :'b')),
  ('departments', format($$insert into public.departments (business_id, code, name) values (%L, 'X', 'x')$$, :'b')),
  ('plus', format($$insert into public.plus (business_id, code, name) values (%L, 'X', 'x')$$, :'b')),
  ('plu_prices', format($$insert into public.plu_prices (plu_id, business_id, level, price) values (%L, %L, 9, 1)$$, :'pb', :'b')),
  ('plu_prices (A business, B plu)', format($$insert into public.plu_prices (plu_id, business_id, level, price) values (%L, %L, 9, 1)$$, :'pb', :'a')),
  ('staff', format($$insert into public.staff (business_id, employee_no, name, role) values (%L, 'X', 'x', 'manager')$$, :'b')),
  ('journal_events', format($$insert into public.journal_events (event_id, business_id, store_id, till_id, seq, type, schema_version, occurred_at, occurred_at_raw, business_date, actor_id, training, payload, prev_hash, hash) values (gen_random_uuid(), %L, %L, %L, 99, 'shift.opened', 1, now(), 'x', '2026-12-05', gen_random_uuid(), false, '{}', %L, %L)$$, :'b', :'b1', :'tb1', repeat('0', 64), repeat('a', 64))),
  ('journal_events (own business, B till)', format($$insert into public.journal_events (event_id, business_id, store_id, till_id, seq, type, schema_version, occurred_at, occurred_at_raw, business_date, actor_id, training, payload, prev_hash, hash) values (gen_random_uuid(), %L, %L, %L, 99, 'shift.opened', 1, now(), 'x', '2026-12-05', gen_random_uuid(), false, '{}', %L, %L)$$, :'a', :'a1', :'tb1', repeat('0', 64), repeat('a', 64))),
  ('journal_events (own business, A2 store)', format($$insert into public.journal_events (event_id, business_id, store_id, till_id, seq, type, schema_version, occurred_at, occurred_at_raw, business_date, actor_id, training, payload, prev_hash, hash) values (gen_random_uuid(), %L, %L, %L, 99, 'shift.opened', 1, now(), 'x', '2026-12-05', gen_random_uuid(), false, '{}', %L, %L)$$, :'a', :'a2', :'ta2', repeat('0', 64), repeat('a', 64))),
  ('memberships (escalation)', format($$insert into public.memberships (business_id, user_id, role) values (%L, %L, 'owner')$$, :'b', :'ua')),
  ('platform_admins (escalation)', format($$insert into public.platform_admins (user_id) values (%L)$$, :'ua')),
  ('hubs', format($$insert into public.hubs (business_id, store_id, hostname) values (%L, %L, 'evil.hub.test.invalid')$$, :'b', :'b2')),
  ('tills (own business, status column)', format($$insert into public.tills (business_id, store_id, name, min, machine_serial_no, ptu_no, status, retired_at, retired_by) values (%L, %L, 'x', 'MIN-Z', 'SNZ', 'PTUZ', 'retired', now(), 'override')$$, :'a', :'a1')),
  ('till_status_events', format($$insert into public.till_status_events (till_id, business_id, store_id, from_status, to_status, actor_kind) values (%L, %L, %L, 'active', 'retiring', 'member')$$, :'tb1', :'b', :'b1')),
  ('till_status_events (own tills)', format($$insert into public.till_status_events (till_id, business_id, store_id, from_status, to_status, actor_kind) values (%L, %L, %L, 'active', 'retiring', 'member')$$, :'ta1', :'a', :'a1')),
  ('till_sync_reports', format($$insert into public.till_sync_reports (till_id, business_id, store_id, hub_contiguous_seq) values (%L, %L, %L, 0)$$, :'tb1', :'b', :'b1')),
  ('till_sync_reports (own tills)', format($$insert into public.till_sync_reports (till_id, business_id, store_id, hub_contiguous_seq) values (%L, %L, %L, 0)$$, :'ta1', :'a', :'a1')),
  ('till_pairing_codes', format($$insert into public.till_pairing_codes (till_id, business_id, store_id, code_hash, expires_at) values (%L, %L, %L, 'x', now())$$, :'tb1', :'b', :'b1'));
insert into checks (kind, actor, rel, stmt, descr)
select 'ins', ac.actor, i.rel, i.stmt, ac.actor || ' cannot insert into ' || i.rel
from ins_stmts i cross join (values ('userA'), ('hubA1')) ac(actor)
order by ac.actor, i.rel;

-- 6. After every attack: B's data is exactly what it was (checked as the database owner).
insert into checks (kind, actor, rel, col, val, descr)
select 'unchanged', 'owner', s.rel, r.col, 'B', 'B rows of ' || s.rel || ' are unchanged'
from snap s join rels r on r.rel = s.rel order by s.rel;

create temp table res (ord int, ok boolean, descr text);
grant all on ids, rels, snap, checks, res, ins_stmts to public;

create function pg_temp.run_matrix() returns void language plpgsql as $$
declare
  c record;
  cur text := '';
  n bigint;
  affected bigint;
  good boolean;
  msg text;
  v uuid;
begin
  for c in select * from checks order by ord loop
    if c.actor <> cur then
      perform tests.as_owner();
      if c.actor = 'userA' then
        perform tests.as_user((select id from ids where k = 'UA'));
      elsif c.actor = 'hubA1' then
        perform tests.as_hub((select id from ids where k = 'HUA1'), (select id from ids where k = 'HA1'),
          (select id from ids where k = 'A1'), (select id from ids where k = 'A'));
      end if;
      cur := c.actor;
    end if;
    v := (select id from ids where k = c.val);
    good := false; msg := null;
    begin
      if c.kind = 'count' then
        execute format('select count(*) from public.%I where %I = $1', c.rel, c.col) into n using v;
        good := n = c.expect; msg := 'count=' || n;
      elsif c.kind = 'unchanged' then
        execute format('select count(*) from public.%I where %I = $1', c.rel, c.col) into n using v;
        good := n = (select s.n from snap s where s.rel = c.rel); msg := 'count=' || n;
      elsif c.kind = 'upd' then
        execute format('update public.%I set %I = %I where %I = $1', c.rel, c.col, c.col, c.col) using v;
        get diagnostics affected = row_count; good := affected = 0; msg := 'rows updated=' || affected;
      elsif c.kind = 'upd_move' then
        execute format('update public.%I set %I = $2 where %I = $1', c.rel, c.col, c.col)
          using (select id from ids where k = 'A'), v;
        get diagnostics affected = row_count; good := affected = 0; msg := 'rows moved=' || affected;
      elsif c.kind = 'del' then
        execute format('delete from public.%I where %I = $1', c.rel, c.col) using v;
        get diagnostics affected = row_count; good := affected = 0; msg := 'rows deleted=' || affected;
      elsif c.kind = 'ins' then
        execute c.stmt;
        good := false; msg := 'insert succeeded';
      end if;
    exception when others then
      -- A refusal (permission denied, RLS violation, trigger or constraint error) is the expected
      -- outcome for writes, and for reads of relations the role may not touch at all.
      good := (c.kind in ('upd', 'upd_move', 'del', 'ins'))
        or (c.kind = 'count' and c.expect = 0 and sqlstate = '42501');
      msg := sqlstate || ' ' || sqlerrm;
    end;
    insert into res values (c.ord, good, c.descr || case when good then '' else ' (' || msg || ')' end);
  end loop;
  perform tests.as_owner();
end $$;

select plan((select count(*)::int from checks));
select pg_temp.run_matrix();
select ok(r.ok, r.descr) from res r order by r.ord;

select * from finish();
rollback;
