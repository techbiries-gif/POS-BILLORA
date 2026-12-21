begin;
select plan(16);

select tests.create_user('ua@x') as ua \gset
select tests.create_user('ub@x') as ub \gset
select tests.create_user('pa@x') as pa \gset
select gen_random_uuid() as a \gset
select gen_random_uuid() as b \gset
select gen_random_uuid() as sa1 \gset
select gen_random_uuid() as sb1 \gset
select gen_random_uuid() as ta1 \gset
select gen_random_uuid() as ta2 \gset
select gen_random_uuid() as tb1 \gset

insert into public.businesses (id, registered_name, tin, registered_address, vat_registered) values
  (:'a', 'Biz A', '123456789', 'Addr A', true),
  (:'b', 'Biz B', '987654321', 'Addr B', false);
insert into public.memberships (business_id, user_id, role) values
  (:'a', :'ua', 'owner'), (:'b', :'ub', 'owner');
insert into public.platform_admins (user_id) values (:'pa');
insert into public.stores (id, business_id, name, address, branch_code) values
  (:'sa1', :'a', 'A1', 'x', '00001'), (:'sb1', :'b', 'B1', 'x', '00001');
insert into public.tills (id, business_id, store_id, name, min, machine_serial_no, ptu_no, status, retired_at, retired_by) values
  (:'ta1', :'a', :'sa1', 'T1', 'MIN-A1', 'SN1', 'PTU1', 'active', null, null),
  (:'ta2', :'a', :'sa1', 'T2', 'MIN-A2', 'SN2', 'PTU2', 'retired', now(), 'override'),
  (:'tb1', :'b', :'sb1', 'TB', 'MIN-B1', 'SNB', 'PTUB', 'active', null, null);

select has_table('public', 'till_pairing_codes', 'till_pairing_codes exists');

-- owner of A issues a code
select tests.as_user(:'ua');
select issue_till_pairing_code(:'ta1') as code1 \gset
select is(length(:'code1'), 11, 'code is 11 characters');
select ok(:'code1' ~ '^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$', 'code is XXXXX-XXXXX in the Crockford alphabet');

select tests.as_owner();
select code_hash as hash1 from public.till_pairing_codes where till_id = :'ta1' \gset
select is(:'hash1', app.pairing_code_hash(:'code1'), 'stored hash is the hash of the issued code');

-- issuing again replaces the hash
select tests.as_user(:'ua');
select issue_till_pairing_code(:'ta1') as code2 \gset
select tests.as_owner();
select is((select count(*)::int from public.till_pairing_codes where till_id = :'ta1'), 1, 'one active code per till');
select isnt((select code_hash from public.till_pairing_codes where till_id = :'ta1'), :'hash1', 'new code replaces the old hash');

-- cross-tenant and unknown/inactive tills
select tests.as_user(:'ub');
select throws_ok(format('select issue_till_pairing_code(%L)', :'ta1'), '42501', 'not_authorized', 'owner of B cannot issue for A till');
select tests.as_user(:'ua');
select throws_ok(format('select issue_till_pairing_code(%L)', gen_random_uuid()), 'P0002', 'till_not_found', 'unknown till');
select throws_ok(format('select issue_till_pairing_code(%L)', :'ta2'), 'P0001', 'till_inactive', 'inactive till refused');

-- platform admin can issue
select tests.as_user(:'pa');
select lives_ok(format('select issue_till_pairing_code(%L)', :'tb1'), 'platform admin can issue');

-- hash equals core's pinned vector (sha256 of ABCDEFGH10)
select tests.as_owner();
select is(app.pairing_code_hash('abcde-fgh1o'),
  'dfbc12397e946d85a0047dd92ac834243bed04ef451734a6413bbed209110ecb', 'hash matches core pairingCodeHash vector');
select is(app.pairing_code_hash('abcde fgh1o'), app.pairing_code_hash('ABCDEFGH10'), 'normalisation ignores spaces and case');
select app.store_till_pairing_code(:'ta1', 'ABCDE-FGH10');
select is((select code_hash from public.till_pairing_codes where till_id = :'ta1'),
  'dfbc12397e946d85a0047dd92ac834243bed04ef451734a6413bbed209110ecb', 'stored hash for fixed code equals core vector');

-- view
select tests.as_user(:'ua');
select ok((select expires_at from public.till_pairing_status where till_id = :'ta1') between now() + interval '23 hours' and now() + interval '25 hours',
  'status view shows expires_at about 24h ahead');
select tests.as_user(:'ub');
select is((select count(*)::int from public.till_pairing_status where till_id = :'ta1'), 0, 'user B sees no rows for A');

-- code_hash is unreadable
select tests.as_user(:'ua');
select throws_ok('select code_hash from public.till_pairing_codes', '42501', null, 'authenticated cannot select code_hash');

select * from finish();
rollback;
