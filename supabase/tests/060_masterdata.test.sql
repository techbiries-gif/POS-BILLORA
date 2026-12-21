begin;
select plan(35);

select tests.create_user('ua@x') as ua \gset
select tests.create_user('hub-a1@x') as ha1 \gset
select tests.create_user('hub-b1@x') as hb1 \gset
select gen_random_uuid() as a \gset
select gen_random_uuid() as b \gset
select gen_random_uuid() as sa1 \gset
select gen_random_uuid() as sa2 \gset
select gen_random_uuid() as sb1 \gset
select gen_random_uuid() as ta1 \gset
select gen_random_uuid() as ta2 \gset
select gen_random_uuid() as ta3 \gset
select gen_random_uuid() as tb1 \gset
select gen_random_uuid() as pa1 \gset
select gen_random_uuid() as pa1x \gset
select gen_random_uuid() as pa2 \gset
select gen_random_uuid() as dep \gset
select gen_random_uuid() as plu1 \gset
select gen_random_uuid() as plu2 \gset
select gen_random_uuid() as hubid \gset

insert into public.businesses (id, registered_name, tin, registered_address, vat_registered) values
  (:'a', 'Biz A', '123456789', 'Addr A', true),
  (:'b', 'Biz B', '987654321', 'Addr B', false);
insert into public.memberships (business_id, user_id, role) values (:'a', :'ua', 'owner');
insert into public.tax_settings (business_id) values (:'a'), (:'b');
insert into public.stores (id, business_id, name, address, branch_code) values
  (:'sa1', :'a', 'A1', 'x', '00001'), (:'sa2', :'a', 'A2', 'x', '00002'), (:'sb1', :'b', 'B1', 'x', '00001');
insert into public.printers (id, business_id, store_id, name, host, active) values
  (:'pa1', :'a', :'sa1', 'Kitchen', '10.0.0.5', true),
  (:'pa1x', :'a', :'sa1', 'Old', '10.0.0.6', false),
  (:'pa2', :'a', :'sa2', 'Bar', '10.0.0.7', true);
insert into public.tills (id, business_id, store_id, name, min, machine_serial_no, ptu_no, receipt_printer_id, status, retired_at, retired_by) values
  (:'ta1', :'a', :'sa1', 'T1', 'MIN-A1', 'SN1', 'PTU1', :'pa1x', 'active', null, null),
  (:'ta2', :'a', :'sa1', 'T2', 'MIN-A2', 'SN2', 'PTU2', null, 'retired', now(), 'override'),
  (:'ta3', :'a', :'sa2', 'T3', 'MIN-A3', 'SN3', 'PTU3', null, 'active', null, null),
  (:'tb1', :'b', :'sb1', 'TB', 'MIN-B1', 'SNB', 'PTUB', null, 'active', null, null);
insert into public.till_pairing_codes (till_id, business_id, store_id, code_hash, expires_at) values
  (:'ta1', :'a', :'sa1', 'hash-a1', now() + interval '1 hour'),
  (:'ta2', :'a', :'sa1', 'hash-expired', now() - interval '1 hour'),
  (:'ta3', :'a', :'sa2', 'hash-a2', now() + interval '1 hour'),
  (:'tb1', :'b', :'sb1', 'hash-b', now() + interval '1 hour');
insert into public.sales_categories (business_id, name) values (:'a', 'Dine-in'), (:'b', 'B-cat');
insert into public.tender_types (business_id, code, name, kind) values (:'a', 'CASH', 'Cash', 'cash');
insert into public.void_reasons (business_id, code, label, kind) values (:'a', 'ERR', 'Error', 'line-void');
insert into public.departments (id, business_id, code, name) values (:'dep', :'a', 'FOOD', 'Food');
insert into public.plus (id, business_id, code, name, department_id) values
  (:'plu1', :'a', 'P1', 'Burger', :'dep'), (:'plu2', :'a', 'P2', 'Fries', null);
insert into public.plu_prices (plu_id, business_id, level, price) values
  (:'plu1', :'a', 1, 15000), (:'plu1', :'a', 3, 17500);
insert into public.staff (business_id, employee_no, name, role, pin_hash, store_ids) values
  (:'a', 'E1', 'All stores', 'cashier', 'pbkdf2-sha256$210000$AAECAwQFBgcICQoLDA0ODw$Et4Dgi7lh45EE_EDjfV56XXKi-9-BTVUvkhGMlvwPCk', '{}'),
  (:'a', 'E2', 'A1 only', 'manager', null, array[:'sa1'::uuid]),
  (:'a', 'E3', 'A2 only', 'cashier', null, array[:'sa2'::uuid]),
  (:'b', 'E1', 'B person', 'cashier', null, '{}');
insert into public.platform_settings (supplier_name, supplier_address, supplier_tin, accreditation_no, accreditation_issued_on)
  values ('Skyshare', 'Manila', '111222333', 'ACC-1', '2026-01-15')
  on conflict (id) do update set supplier_name = excluded.supplier_name, supplier_address = excluded.supplier_address,
    supplier_tin = excluded.supplier_tin, accreditation_no = excluded.accreditation_no,
    accreditation_issued_on = excluded.accreditation_issued_on, accreditation_valid_until = null;

-- normal user is not a hub
select tests.as_user(:'ua');
select throws_ok('select public.hub_masterdata(0)', '42501', 'not_a_hub', 'normal user gets not_a_hub');
select tests.as_anon();
select throws_ok('select public.hub_masterdata(0)', '42501', null, 'anon cannot call it');
-- hub whose store does not belong to its claimed business
select tests.as_hub(:'ha1', :'hubid', :'sa1', :'b');
select throws_ok('select public.hub_masterdata(0)', '42501', 'not_a_hub', 'store/business mismatch refused');

-- hub A1
select tests.as_hub(:'ha1', :'hubid', :'sa1', :'a');
select public.hub_masterdata(0) as md \gset
select tests.as_owner();
select is((:'md'::jsonb) ->> 'version', (select masterdata_version::text from public.businesses where id = :'a'), 'version matches business');
select is(((:'md'::jsonb) -> 'store' ->> 'id')::uuid, :'sa1'::uuid, 'own store');
select is((:'md'::jsonb) -> 'store' ->> 'businessDayCutoff', '05:00', 'cutoff HH:MM');
select ok((:'md'::jsonb) ->> 'issuedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+08:00$', 'issuedAt ISO +08:00');
select is((select count(*)::int from jsonb_array_elements((:'md'::jsonb) -> 'tills')), 2, 'only A1 tills, inactive included');
select is((select count(*)::int from jsonb_array_elements((:'md'::jsonb) -> 'tills') t where (t ->> 'storeId')::uuid <> :'sa1'::uuid), 0, 'no tills of other stores');
select set_eq(
  format($q$select (p ->> 'id')::uuid from jsonb_array_elements(%L::jsonb -> 'printers') p$q$, :'md'),
  array[:'pa1'::uuid, :'pa1x'::uuid],
  'printers: active ones plus inactive one referenced by a till');
select is((select count(*)::int from jsonb_array_elements((:'md'::jsonb) -> 'tillPairing')), 1, 'one unexpired pairing code of A1 only');
select is((:'md'::jsonb) -> 'tillPairing' -> 0 ->> 'codeHash', 'hash-a1', 'pairing code hash of A1');
select ok((:'md'::jsonb) -> 'tillPairing' -> 0 ->> 'expiresAt' ~ '\+08:00$', 'expiresAt ISO +08:00');
select is((select count(*)::int from jsonb_object_keys((:'md'::jsonb) -> 'taxSettings')), 4, 'taxSettings has exactly 4 keys');
select is((:'md'::jsonb) -> 'taxSettings' ->> 'vatRateBp', '1200', 'vat rate');
select is((:'md'::jsonb) -> 'supplier' ->> 'accreditationValidUntil', null, 'null valid-until stays null');
select is((:'md'::jsonb) -> 'supplier' ->> 'accreditationIssuedOn', '2026-01-15', 'issued-on is a date string');
select is(jsonb_array_length((:'md'::jsonb) -> 'salesCategories'), 1, 'only own business categories');
select is(
  (select jsonb_array_length(p -> 'prices') from jsonb_array_elements((:'md'::jsonb) -> 'plus') p where p ->> 'code' = 'P1'),
  10, 'prices has length 10');
select is(
  (select p -> 'prices' from jsonb_array_elements((:'md'::jsonb) -> 'plus') p where p ->> 'code' = 'P1'),
  '[15000, null, 17500, null, null, null, null, null, null, null]'::jsonb, 'missing levels are null');
select is(
  (select p -> 'prices' from jsonb_array_elements((:'md'::jsonb) -> 'plus') p where p ->> 'code' = 'P2'),
  '[null, null, null, null, null, null, null, null, null, null]'::jsonb, 'plu without prices: ten nulls');
select set_eq(
  format($q$select u ->> 'employeeNo' from jsonb_array_elements(%L::jsonb -> 'users') u$q$, :'md'),
  array['E1', 'E2'], 'users: unrestricted and A1 staff, not A2-only, not business B');
select is(
  (select u ->> 'pinHash' from jsonb_array_elements((:'md'::jsonb) -> 'users') u where u ->> 'employeeNo' = 'E1'),
  'pbkdf2-sha256$210000$AAECAwQFBgcICQoLDA0ODw$Et4Dgi7lh45EE_EDjfV56XXKi-9-BTVUvkhGMlvwPCk', 'pinHash included');
select is((select count(*)::int from jsonb_array_elements((:'md'::jsonb) -> 'users') u where u ? 'storeIds'), 0, 'users carry no storeIds');

-- unchanged
select tests.as_hub(:'ha1', :'hubid', :'sa1', :'a');
select is(public.hub_masterdata(((:'md'::jsonb) ->> 'version')::bigint),
  jsonb_build_object('unchanged', true, 'version', ((:'md'::jsonb) ->> 'version')::bigint), 'current version returns unchanged');

-- hub B sees nothing of A
select tests.as_hub(:'hb1', :'hubid', :'sb1', :'b');
select public.hub_masterdata(0) as mdb \gset
select tests.as_owner();
select is(jsonb_array_length((:'mdb'::jsonb) -> 'tills'), 1, 'hub B: its one till only');
select is(jsonb_array_length((:'mdb'::jsonb) -> 'plus') + jsonb_array_length((:'mdb'::jsonb) -> 'printers')
  + jsonb_array_length((:'mdb'::jsonb) -> 'users') - 1, 0, 'hub B: no plus or printers, only its one user');

-- version bumps
select masterdata_version as v0 from public.businesses where id = :'a' \gset
update public.plu_prices set price = 16000 where plu_id = :'plu1' and level = 1;
select cmp_ok((select masterdata_version from public.businesses where id = :'a'), '>', :v0::bigint, 'price update bumps version');
select masterdata_version as v1 from public.businesses where id = :'a' \gset
update public.till_pairing_codes set expires_at = now() + interval '2 hours' where till_id = :'ta1';
select cmp_ok((select masterdata_version from public.businesses where id = :'a'), '>', :v1::bigint, 'pairing code change bumps version');
select masterdata_version as v2 from public.businesses where id = :'a' \gset
insert into public.staff (business_id, employee_no, name, role) values (:'a', 'E9', 'New', 'cashier');
select cmp_ok((select masterdata_version from public.businesses where id = :'a'), '>', :v2::bigint, 'staff insert bumps version');
select masterdata_version as v3 from public.businesses where id = :'a' \gset
select masterdata_version as vb from public.businesses where id = :'b' \gset
update public.platform_settings set supplier_name = 'Skyshare 2';
select is((select masterdata_version from public.businesses where id = :'a'), :v3::bigint + 1, 'platform_settings update bumps business A once');
select is((select masterdata_version from public.businesses where id = :'b'), :vb::bigint + 1, 'platform_settings update bumps business B too');
select masterdata_version as v4 from public.businesses where id = :'a' \gset
update public.businesses set updated_at = now() + interval '1 second' where id = :'a';
select is((select masterdata_version from public.businesses where id = :'a'), :v4::bigint, 'updated_at-only change does not bump');
update public.businesses set trade_name = 'Trade' where id = :'a';
select is((select masterdata_version from public.businesses where id = :'a'), :v4::bigint + 1, 'business profile change bumps once');
select masterdata_version as v5 from public.businesses where id = :'a' \gset
delete from public.plu_prices where plu_id = :'plu1' and level = 3;
select is((select masterdata_version from public.businesses where id = :'a'), :v5::bigint + 1, 'delete bumps once');

select * from finish();
rollback;
