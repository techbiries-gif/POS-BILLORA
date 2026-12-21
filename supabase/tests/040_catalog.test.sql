begin;
select plan(48);

select tests.create_user('pa@x') as pa \gset
select tests.create_user('ua@x') as ua \gset
select tests.create_user('ub@x') as ub \gset
select tests.create_user('ux@x') as ux \gset
insert into public.platform_admins (user_id) values (:'pa');

select tests.as_user(:'pa');
select public.create_business('{"registeredName":"Biz A","tin":"123456789","registeredAddress":"Addr A","vatRegistered":true}'::jsonb) as a \gset
select public.create_business('{"registeredName":"Biz B","tin":"987654321","registeredAddress":"Addr B","vatRegistered":true}'::jsonb) as b \gset

-- Seed as owner
select tests.as_owner();
insert into public.memberships (business_id, user_id, role) values (:'a', :'ua', 'owner'), (:'b', :'ub', 'owner');
insert into public.departments (business_id, code, name) values (:'a', 'FOOD', 'Food'), (:'b', 'DRINK', 'Drinks');
select id as da from public.departments where business_id = :'a' \gset
select id as db from public.departments where business_id = :'b' \gset
insert into public.plus (business_id, code, name, department_id) values (:'a', 'P1', 'Burger', :'da'), (:'b', 'B1', 'Cola', :'db');
select id as pa1 from public.plus where business_id = :'a' and code = 'P1' \gset
select id as pb1 from public.plus where business_id = :'b' and code = 'B1' \gset
insert into public.plu_prices (plu_id, business_id, level, price) values
  (:'pa1', :'a', 1, 15000), (:'pa1', :'a', 2, 17000), (:'pb1', :'b', 1, 5000);

select is((select count(*)::int from information_schema.columns
  where table_schema = 'public' and column_name = 'store_id'
    and table_name in ('departments', 'plus', 'plu_prices')), 0, 'no store_id on any catalog table');

-- Isolation: select
select tests.as_user(:'ub');
select is((select count(*)::int from public.departments where business_id = :'a'), 0, 'ub cannot see A departments');
select is((select count(*)::int from public.plus where business_id = :'a'), 0, 'ub cannot see A plus');
select is((select count(*)::int from public.plu_prices where business_id = :'a'), 0, 'ub cannot see A plu_prices');
select is((select count(*)::int from public.plus), 1, 'ub sees only its own plu');
select tests.as_user(:'ux');
select is((select count(*)::int from public.plus), 0, 'non-member sees no plus');
select tests.as_user(:'pa');
select is((select count(*)::int from public.plus where business_id in (:'a', :'b')), 2, 'platform admin sees all plus');

-- Isolation: insert
select tests.as_user(:'ub');
select throws_ok(format('insert into public.departments (business_id, code, name) values (%L, %L, %L)', :'a', 'X', 'x'),
  '42501', null, 'ub cannot insert A department');
select throws_ok(format('insert into public.plus (business_id, code, name) values (%L, %L, %L)', :'a', 'X', 'x'),
  '42501', null, 'ub cannot insert A plu');
select throws_ok(format('insert into public.plu_prices (plu_id, business_id, level, price) values (%L, %L, 3, 100)', :'pa1', :'a'),
  '42501', null, 'ub cannot insert A plu_price');

-- Isolation: update / delete
with u as (update public.departments set name = 'Hack' where business_id = :'a' returning 1)
select is((select count(*)::int from u), 0, 'ub cannot update A departments');
with u as (update public.plus set name = 'Hack' where business_id = :'a' returning 1)
select is((select count(*)::int from u), 0, 'ub cannot update A plus');
with u as (update public.plu_prices set price = 1 where business_id = :'a' returning 1)
select is((select count(*)::int from u), 0, 'ub cannot update A plu_prices');
with d as (delete from public.plu_prices where business_id = :'a' returning 1)
select is((select count(*)::int from d), 0, 'ub cannot delete A plu_prices');
select tests.as_owner();
select is((select count(*)::int from public.plu_prices where business_id = :'a'), 2, 'A price rows still intact');

-- Owner A: constraints
select tests.as_user(:'ua');
select throws_ok(format('insert into public.plu_prices (plu_id, business_id, level, price) values (%L, %L, 0, 100)', :'pa1', :'a'),
  '23514', null, 'level 0 rejected');
select throws_ok(format('insert into public.plu_prices (plu_id, business_id, level, price) values (%L, %L, 11, 100)', :'pa1', :'a'),
  '23514', null, 'level 11 rejected');
select throws_ok(format('insert into public.plu_prices (plu_id, business_id, level, price) values (%L, %L, 3, -1)', :'pa1', :'a'),
  '23514', null, 'negative price rejected');
select lives_ok(format('insert into public.plu_prices (plu_id, business_id, level, price) values (%L, %L, 3, 0)', :'pa1', :'a'),
  'price 0 accepted (free item)');
select throws_ok(format('insert into public.plus (business_id, code, name, tax_class) values (%L, %L, %L, %L)', :'a', 'T1', 't', 'vat_exempt'),
  '23514', null, 'vat_exempt rejected');
select lives_ok(format('insert into public.plus (business_id, code, name, tax_class) values (%L, %L, %L, %L)', :'a', 'T2', 't', 'vat-exempt'),
  'vat-exempt accepted');
select lives_ok(format('insert into public.plus (business_id, code, name, tax_class) values (%L, %L, %L, %L)', :'a', 'T3', 't', 'zero-rated'),
  'zero-rated accepted');
select throws_ok(format('insert into public.plus (business_id, code, name) values (%L, %L, %L)', :'a', 'bad code!', 't'),
  '23514', null, 'invalid code rejected');
select throws_ok(format('insert into public.plus (business_id, code, name) values (%L, %L, %L)', :'a', 'P1', 'dup'),
  '23505', null, 'plu code unique per business');
select lives_ok(format('insert into public.plus (business_id, code, name) values (%L, %L, %L)', :'a', 'B1', 'same code other tenant ok'),
  'same code allowed in another business');
select throws_ok(format('insert into public.plu_prices (plu_id, business_id, level, price) values (%L, %L, 4, 100)', :'pb1', :'a'),
  'P0001', 'plu_business_mismatch', 'plu_price business must match the plu');
select throws_ok(format('insert into public.plus (business_id, code, name, department_id) values (%L, %L, %L, %L)', :'a', 'D1', 'x', :'db'),
  'P0001', 'department_business_mismatch', 'department must belong to same business');
select lives_ok(format('delete from public.plu_prices where plu_id = %L and level = 3', :'pa1'), 'owner can delete a price row');
select throws_ok(format('delete from public.plus where business_id = %L', :'a'), '42501', null, 'plus cannot be deleted');
select throws_ok(format('delete from public.departments where business_id = %L', :'a'), '42501', null, 'departments cannot be deleted');

-- import_plus
select is(public.import_plus(:'a', $j$[
  {"code":"P1","name":"Burger XL","departmentCode":"food","prices":[20000,null,null,null,null,null,null,null,null,null]},
  {"code":"P2","name":"Fries","nameAlt":"Patatas","taxClass":"vat-exempt","scPwdEligible":false,"prices":[5000,null,3000,null,null,null,null,null,null,0]}
]$j$::jsonb), '{"inserted":1,"updated":1}'::jsonb, 'import returns inserted/updated counts');
select tests.as_owner();
select is((select count(*)::int from public.plu_prices where plu_id = :'pa1'), 1, 'existing PLU prices replaced (old level 2 gone)');
select is((select count(*)::int from public.plu_prices pp join public.plus p on p.id = pp.plu_id where p.business_id = :'a' and p.code = 'P2'), 3, 'new PLU has one price row per non-null level');
select results_eq(format('select name, department_id::text, tax_class, sc_pwd_eligible, open_price, name_alt from public.plus where business_id = %L and code in (%L, %L) order by code', :'a', 'P1', 'P2'),
  format($q$values ('Burger XL', %L, 'vatable', true, false, null), ('Fries', null, 'vat-exempt', false, false, 'Patatas')$q$, :'da'),
  'import maps fields and applies defaults');

select tests.as_user(:'ua');
select throws_ok(format('select public.import_plus(%L, %L::jsonb)', :'a',
  '[{"code":"N1","name":"ok","prices":[100,null,null,null,null,null,null,null,null,null]},{"code":"N2","name":"bad","departmentCode":"NOPE","prices":[100,null,null,null,null,null,null,null,null,null]}]'),
  'P0001', 'import_row_invalid:1:department_unknown', 'bad department raises with index and reason');
select tests.as_owner();
select is((select count(*)::int from public.plus where business_id = :'a' and code in ('N1', 'N2')), 0, 'bad row rolls back the whole call');

select tests.as_user(:'ua');
select throws_ok(format('select public.import_plus(%L, %L::jsonb)', :'a',
  '[{"code":"N3","name":"x","prices":[null,200,null,null,null,null,null,null,null,null]}]'),
  'P0001', 'import_row_invalid:0:price_required', 'missing price_1 without open price raises price_required');
select lives_ok(format('select public.import_plus(%L, %L::jsonb)', :'a',
  '[{"code":"N3","name":"x","openPrice":true,"prices":[null,null,null,null,null,null,null,null,null,null]}]'),
  'open price item may have no prices');
select throws_ok(format('select public.import_plus(%L, %L::jsonb)', :'a', '[{"code":"bad code","name":"x","prices":[1,null,null,null,null,null,null,null,null,null]}]'),
  'P0001', 'import_row_invalid:0:code_invalid', 'code_invalid');
select throws_ok(format('select public.import_plus(%L, %L::jsonb)', :'a', '[{"code":"N4","name":"  ","prices":[1,null,null,null,null,null,null,null,null,null]}]'),
  'P0001', 'import_row_invalid:0:name_missing', 'name_missing');
select throws_ok(format('select public.import_plus(%L, %L::jsonb)', :'a', '[{"code":"N4","name":"x","taxClass":"vat_exempt","prices":[1,null,null,null,null,null,null,null,null,null]}]'),
  'P0001', 'import_row_invalid:0:tax_class_invalid', 'tax_class_invalid');
select throws_ok(format('select public.import_plus(%L, %L::jsonb)', :'a', '[{"code":"N4","name":"x","prices":[1,2,3]}]'),
  'P0001', 'import_row_invalid:0:prices_invalid', 'prices not length 10');
select throws_ok(format('select public.import_plus(%L, %L::jsonb)', :'a', '[{"code":"N4","name":"x","prices":[-5,null,null,null,null,null,null,null,null,null]}]'),
  'P0001', 'import_row_invalid:0:prices_invalid', 'negative price in import');
select throws_ok(format('select public.import_plus(%L, (select jsonb_agg(jsonb_build_object(%L, g::text, %L, %L, %L, jsonb_build_array(1,null,null,null,null,null,null,null,null,null))) from generate_series(1, 5001) g))',
  :'a', 'code', 'name', 'n', 'prices'), 'P0001', 'batch_too_large', 'over 5000 rows rejected');

-- User A importing into B
select throws_ok(format('select public.import_plus(%L, %L::jsonb)', :'b',
  '[{"code":"EVIL","name":"x","prices":[1,null,null,null,null,null,null,null,null,null]},{"code":"B1","name":"Hijack","prices":[1,null,null,null,null,null,null,null,null,null]}]'),
  '42501', 'not_authorized', 'user A cannot import into B');
select tests.as_owner();
select is((select count(*)::int from public.plus where business_id = :'b'), 1, 'B plus unchanged (nothing inserted)');
select is((select name from public.plus where id = :'pb1'), 'Cola', 'B existing plu not updated');
select tests.as_anon();
select throws_ok(format('select public.import_plus(%L, %L::jsonb)', :'a', '[]'), '42501', null, 'anon cannot call import_plus');

select * from finish();
rollback;
