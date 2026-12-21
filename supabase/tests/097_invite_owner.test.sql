begin;
select plan(11);

select tests.create_user('pa@x') as pa \gset
select tests.create_user('ua@x') as ua \gset
select tests.create_user('Plain@x') as plain \gset
select tests.create_user('new-owner@x') as nu \gset
select gen_random_uuid() as a \gset
select gen_random_uuid() as b \gset

insert into public.businesses (id, registered_name, tin, registered_address, vat_registered)
  values (:'a', 'Biz A', '123456789', 'Addr A', true), (:'b', 'Biz B', '223456789', 'Addr B', true);
insert into public.memberships (business_id, user_id, role) values (:'a', :'ua', 'owner');
insert into public.platform_admins (user_id) values (:'pa');

select tests.as_user(:'pa');
select is(public.invite_owner_check(:'b'), true, 'platform admin passes the check');
select throws_ok(format('select public.invite_owner_check(%L)', gen_random_uuid()), 'P0002',
  'business_not_found', 'unknown business');

select tests.as_user(:'ua');
select throws_ok(format('select public.invite_owner_check(%L)', :'b'), '42501',
  'not_platform_admin', 'owner of A cannot invite into B');
select throws_ok(format('select public.invite_owner_check(%L)', :'a'), '42501',
  'not_platform_admin', 'owner of A cannot invite into own business either');
select throws_ok(format('select public.auth_user_id_by_email(%L)', 'ua@x'), '42501', null,
  'authenticated cannot look up users');
select throws_ok(format('select public.add_business_owner(%L, %L)', :'b', :'ua'), '42501', null,
  'authenticated cannot add owners');

select tests.as_user(:'plain');
select throws_ok(format('select public.invite_owner_check(%L)', :'a'), '42501',
  'not_platform_admin', 'ordinary user');

select tests.as_service();
select is(public.auth_user_id_by_email('PLAIN@X'), :'plain'::uuid, 'lookup is case-insensitive');
select is(public.auth_user_id_by_email('nobody@x'), null::uuid, 'unknown email is null');
select is(public.add_business_owner(:'b', :'nu'), 'added', 'first add');
select is(public.add_business_owner(:'b', :'nu'), 'exists', 'second add is a no-op');

select * from finish();
rollback;
