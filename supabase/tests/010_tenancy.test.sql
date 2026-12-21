begin;
select plan(25);

select tests.create_user('ua@x') as ua \gset
select tests.create_user('ub@x') as ub \gset
select tests.create_user('pa@x') as pa \gset
select gen_random_uuid() as a \gset
select gen_random_uuid() as b \gset
select gen_random_uuid() as hubid \gset
select gen_random_uuid() as storeid \gset

insert into public.businesses (id, registered_name, tin, registered_address, vat_registered) values
  (:'a', 'Biz A', '123456789', 'Addr A', true),
  (:'b', 'Biz B', '987654321', 'Addr B', false);
insert into public.memberships (business_id, user_id, role) values
  (:'a', :'ua', 'owner'), (:'b', :'ub', 'owner');
insert into public.platform_admins (user_id) values (:'pa');
insert into public.stores (id, business_id, name, address, branch_code) values
  (:'storeid', :'a', 'A1', 'x', '00001');

select has_table('public', 'businesses', 'businesses exists');
select has_table('public', 'memberships', 'memberships exists');
select has_table('public', 'platform_admins', 'platform_admins exists');
select has_function('app', 'is_platform_admin', 'is_platform_admin exists');
select has_function('public', 'app_whoami', 'app_whoami exists');

-- owner of A
select tests.as_user(:'ua');
select results_eq('select id from public.businesses', array[:'a'::uuid], 'ua sees only A');
select is_empty(format('select 1 from public.businesses where id = %L', :'b'), 'ua cannot see B');
with u as (update public.businesses set registered_name = 'x' where id = :'b' returning 1)
select is(count(*)::int, 0, 'ua update of B affects 0 rows') from u;
with u as (update public.businesses set registered_name = 'A2' where id = :'a' returning 1)
select is(count(*)::int, 1, 'ua can update A') from u;
select throws_ok(
  $$insert into public.businesses (registered_name, tin, registered_address, vat_registered) values ('n', '111111111', 'x', true)$$,
  '42501', null, 'ua cannot insert a business');
select throws_ok(format('delete from public.businesses where id = %L', :'a'),
  '42501', null, 'ua cannot delete a business');
select throws_ok(format('insert into public.memberships (business_id, user_id, role) values (%L, %L, %L)', :'a', :'ub', 'admin'),
  '42501', null, 'ua cannot write memberships');
select results_eq('select user_id from public.memberships', array[:'ua'::uuid], 'ua sees own business memberships only');
select is_empty('select * from public.platform_admins', 'ua sees no platform_admins');
select is((select public.app_whoami()),
  jsonb_build_object('isPlatformAdmin', false,
    'memberships', jsonb_build_array(jsonb_build_object('businessId', :'a', 'role', 'owner'))),
  'whoami as ua');
select is((select app.has_role(:'a', array['owner'])), true, 'has_role owner on A');
select is((select app.has_role(:'b', array['owner'])), false, 'no role on B');
select is((select app.hub_store_id()), null::uuid, 'hub_store_id null for user');

-- platform admin
select tests.as_user(:'pa');
select results_eq(format('select id from public.businesses where id in (%L, %L) order by registered_name', :'a', :'b'), array[:'a'::uuid, :'b'::uuid], 'pa sees A and B');
select throws_ok(
  $$insert into public.businesses (registered_name, tin, registered_address, vat_registered) values ('n', '111111111', 'x', true)$$,
  '42501', null, 'pa cannot insert a business');
select throws_ok(format('insert into public.platform_admins (user_id) values (%L)', :'ub'),
  '42501', null, 'pa cannot insert platform_admins');
select is((select (public.app_whoami())->>'isPlatformAdmin'), 'true', 'whoami as pa');

-- anon
select tests.as_anon();
select is_empty('select * from public.businesses', 'anon sees no businesses');

-- hub
select tests.as_hub(:'ua', :'hubid', :'storeid', :'a');
select is((select app.hub_store_id()), :'storeid'::uuid, 'hub_store_id under hub');

-- constraint
select tests.as_owner();
select throws_ok(
  $$insert into public.businesses (registered_name, tin, registered_address, vat_registered) values ('n', '12345678', 'x', true)$$,
  '23514', null, 'tin must be 9 digits');

select * from finish();
rollback;
