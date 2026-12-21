begin;
select plan(27);

select tests.create_user('pa@x') as pa \gset
select tests.create_user('ua@x') as ua \gset
select tests.create_user('ub@x') as ub \gset
insert into public.platform_admins (user_id) values (:'pa');

select tests.as_user(:'pa');
select public.create_business('{"registeredName":"Biz A","tin":"123456789","registeredAddress":"Addr A","vatRegistered":true}'::jsonb) as a \gset
select public.create_business('{"registeredName":"Biz B","tin":"987654321","registeredAddress":"Addr B","vatRegistered":true}'::jsonb) as b \gset

select tests.as_owner();
insert into public.memberships (business_id, user_id, role) values (:'a', :'ua', 'owner'), (:'b', :'ub', 'owner');
insert into public.stores (business_id, name, address, branch_code) values
  (:'a', 'Store A', 'x', '00001'), (:'b', 'Store B', 'x', '00001');
select id as store_a from public.stores where business_id = :'a' \gset
select id as store_b from public.stores where business_id = :'b' \gset
insert into public.staff (business_id, employee_no, name, role, pin_hash) values
  (:'a', 'E1', 'Ann', 'cashier', 'pbkdf2-sha256$210000$AAECAwQFBgcICQoLDA0ODw$Et4Dgi7lh45EE_EDjfV56XXKi-9-BTVUvkhGMlvwPCk'),
  (:'a', 'E2', 'Ben', 'supervisor', null),
  (:'b', 'E1', 'Bea', 'manager', null);
select id as s1 from public.staff where business_id = :'a' and employee_no = 'E1' \gset
select id as s2 from public.staff where business_id = :'a' and employee_no = 'E2' \gset
select id as sb from public.staff where business_id = :'b' \gset

select has_table('public', 'staff', 'staff exists');
select has_function('public', 'can_set_staff_pin', 'can_set_staff_pin exists');
select has_function('public', 'set_staff_pin_hash', 'set_staff_pin_hash exists');

-- pin_hash check constraint
select throws_ok(
  format('update public.staff set pin_hash = %L where id = %L', '$2a$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234', :'s2'),
  '23514', null, 'bcrypt hash violates the pin_hash check');
select lives_ok(
  format('update public.staff set pin_hash = %L where id = %L', 'pbkdf2-sha256$210000$AAECAwQFBgcICQoLDA0ODw$Et4Dgi7lh45EE_EDjfV56XXKi-9-BTVUvkhGMlvwPCk', :'s2'),
  'pbkdf2 hash accepted by the check');
update public.staff set pin_hash = null where id = :'s2';

-- store_ids trigger
select throws_ok(
  format('insert into public.staff (business_id, employee_no, name, role, store_ids) values (%L, %L, %L, %L, array[%L]::uuid[])',
    :'a', 'E9', 'Zed', 'cashier', :'store_b'),
  'P0001', 'staff_store_mismatch', 'store of another business rejected');
select lives_ok(
  format('insert into public.staff (business_id, employee_no, name, role, store_ids) values (%L, %L, %L, %L, array[%L]::uuid[])',
    :'a', 'E8', 'Yan', 'cashier', :'store_a'),
  'own store accepted');

-- owner A
select tests.as_user(:'ua');
select throws_ok('select pin_hash from public.staff', '42501', null, 'authenticated cannot select pin_hash');
select throws_ok('select * from public.staff', '42501', null, 'select * on staff is denied');
select is((select count(*)::int from public.staff where business_id = :'a'), 3, 'ua sees A staff via granted columns');
select is((select count(*)::int from public.staff where business_id = :'b'), 0, 'ua cannot see B staff');
select throws_ok(format('update public.staff set pin_hash = %L where id = %L', 'pbkdf2-sha256$210000$AAAA$BBBB', :'s2'),
  '42501', null, 'authenticated cannot update pin_hash');
select throws_ok(format('delete from public.staff where id = %L', :'s2'), '42501', null, 'no delete');
select lives_ok(format('update public.staff set name = %L where id = %L', 'Benny', :'s2'), 'ua can edit A staff');
select throws_ok(
  format('insert into public.staff (business_id, employee_no, name, role) values (%L, %L, %L, %L)', :'b', 'E5', 'x', 'cashier'),
  '42501', null, 'ua cannot insert B staff');
select is((select has_pin from public.staff_public where id = :'s1'), true, 'has_pin true');
select is((select has_pin from public.staff_public where id = :'s2'), false, 'has_pin false');
select is((select count(*)::int from public.staff_public where business_id = :'b'), 0, 'ua sees no B rows in view');
select is((select public.can_set_staff_pin(:'s1')), true, 'owner A can set PIN on A staff');
select is((select public.can_set_staff_pin(:'sb')), false, 'owner A cannot set PIN on B staff');
select throws_ok(format('select public.set_staff_pin_hash(%L, %L)', :'s2', 'pbkdf2-sha256$210000$AAAA$BBBB'),
  '42501', null, 'authenticated cannot call set_staff_pin_hash');

-- owner B
select tests.as_user(:'ub');
select is((select public.can_set_staff_pin(:'s1')), false, 'owner B cannot set PIN on A staff');
select is((select count(*)::int from public.staff_public), 1, 'ub sees only its staff in the view');

-- anon
select tests.as_anon();
select throws_ok('select id from public.staff', '42501', null, 'anon has no access to staff');

-- service role
select tests.as_service();
select lives_ok(format('select public.set_staff_pin_hash(%L, %L)', :'s2', 'pbkdf2-sha256$210000$AAECAwQFBgcICQoLDA0ODw$Et4Dgi7lh45EE_EDjfV56XXKi-9-BTVUvkhGMlvwPCk'),
  'service_role can set a hash');
select throws_ok(format('select public.set_staff_pin_hash(%L, %L)', :'s2', '$2a$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234'),
  '23514', null, 'service_role bcrypt hash violates check');
select tests.as_owner();
select is((select pin_hash is not null from public.staff where id = :'s2'), true, 'hash stored');

select * from finish();
rollback;
