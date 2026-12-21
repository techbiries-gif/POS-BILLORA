begin;
select plan(20);

select tests.create_user('ua@x') as ua \gset
select tests.create_user('ub@x') as ub \gset
select tests.create_user('pa@x') as pa \gset
select gen_random_uuid() as a \gset
select gen_random_uuid() as b \gset
select gen_random_uuid() as sa1 \gset
select gen_random_uuid() as sa2 \gset
select gen_random_uuid() as sb1 \gset
select gen_random_uuid() as pa1 \gset
select gen_random_uuid() as pa2 \gset
select gen_random_uuid() as pb1 \gset
select gen_random_uuid() as ta1 \gset
select gen_random_uuid() as tb1 \gset

insert into public.businesses (id, registered_name, tin, registered_address, vat_registered) values
  (:'a', 'Biz A', '123456789', 'Addr A', true),
  (:'b', 'Biz B', '987654321', 'Addr B', false);
insert into public.memberships (business_id, user_id, role) values
  (:'a', :'ua', 'owner'), (:'b', :'ub', 'owner');
insert into public.platform_admins (user_id) values (:'pa');

insert into public.stores (id, business_id, name, address, branch_code) values
  (:'sa1', :'a', 'A1', 'x', '00001'), (:'sa2', :'a', 'A2', 'x', '00002'), (:'sb1', :'b', 'B1', 'x', '00001');
insert into public.printers (id, business_id, store_id, name, host) values
  (:'pa1', :'a', :'sa1', 'P1', '192.168.1.50'), (:'pa2', :'a', :'sa2', 'P2', 'printer.local'),
  (:'pb1', :'b', :'sb1', 'PB', '192.168.2.50');
insert into public.tills (id, business_id, store_id, name, min, machine_serial_no, ptu_no) values
  (:'ta1', :'a', :'sa1', 'T1', 'MIN-A1', 'SN1', 'PTU1'),
  (:'tb1', :'b', :'sb1', 'TB', 'MIN-B1', 'SNB', 'PTUB');

select has_table('public', 'stores', 'stores exists');
select has_table('public', 'printers', 'printers exists');
select has_table('public', 'tills', 'tills exists');

select tests.as_user(:'ua');
select results_eq('select id from public.stores order by name', array[:'sa1'::uuid, :'sa2'::uuid], 'ua sees only A stores');
select results_eq('select id from public.printers order by name', array[:'pa1'::uuid, :'pa2'::uuid], 'ua sees only A printers');
select results_eq('select id from public.tills', array[:'ta1'::uuid], 'ua sees only A tills');
select throws_ok(
  format('insert into public.tills (business_id, store_id, name, min, machine_serial_no, ptu_no) values (%L, %L, %L, %L, %L, %L)',
    :'a', :'sb1', 'x', 'MIN-X', 'S', 'P'),
  'P0001', 'store_business_mismatch', 'till with business A but store of B rejected');
select throws_ok(
  format('update public.tills set receipt_printer_id = %L where id = %L', :'pa2', :'ta1'),
  'P0001', 'printer_store_mismatch', 'receipt printer from another store rejected');
select throws_ok(
  format('update public.tills set receipt_printer_id = %L where id = %L', :'pb1', :'ta1'),
  'P0001', 'printer_store_mismatch', 'printer of business B cannot be receipt printer of A till');
select throws_ok(
  format('insert into public.tills (business_id, store_id, name, min, machine_serial_no, ptu_no) values (%L, %L, %L, %L, %L, %L)',
    :'a', :'sa1', 'dup', 'MIN-A1', 'S', 'P'),
  '23505', null, 'duplicate MIN within a business rejected');
insert into public.stores (business_id, name, address, branch_code) values (:'a', 'A3', 'x', '00003');
select is((select business_day_cutoff from public.stores where name = 'A3'), '05:00'::time, 'business_day_cutoff defaults to 05:00');
select lives_ok(format('update public.tills set min = %L where id = %L', 'MIN-A1b', :'ta1'),
  'MIN edit succeeds while till has no events');
select throws_ok(
  format('insert into public.printers (business_id, store_id, name, host, port) values (%L, %L, %L, %L, 0)', :'a', :'sa1', 'p', '192.168.1.9'),
  '23514', null, 'printer port 0 rejected');
select throws_ok(
  format('insert into public.printers (business_id, store_id, name, host, width) values (%L, %L, %L, %L, 40)', :'a', :'sa1', 'p', '192.168.1.9'),
  '23514', null, 'printer width 40 rejected');
select throws_ok(format('delete from public.tills where id = %L', :'ta1'), '42501', null, 'ua cannot delete a till');

select tests.as_user(:'ub');
with u as (update public.tills set name = 'hacked' where id = :'ta1' returning 1)
select is(count(*)::int, 0, 'ub update of A till affects 0 rows') from u;

select tests.as_anon();
select is_empty('select 1 from public.stores union all select 1 from public.printers union all select 1 from public.tills',
  'anon sees nothing');

select tests.as_user(:'pa');
select lives_ok(
  format('insert into public.stores (business_id, name, address, branch_code) values (%L, %L, %L, %L)', :'b', 'B2', 'x', '00009'),
  'platform admin can insert a store for B');

-- Once a till has journal events its MIN is locked; renaming still works.
select tests.as_owner();
insert into public.journal_events (event_id, business_id, store_id, till_id, seq, type, schema_version,
  occurred_at, occurred_at_raw, business_date, actor_id, training, payload, prev_hash, hash)
values (gen_random_uuid(), :'a', :'sa1', :'ta1', 1, 'shift.opened', 1, '2026-12-05T12:00:00+08:00',
  '2026-12-05T12:00:00+08:00', '2026-12-05', gen_random_uuid(), false, '{}', repeat('0', 64), repeat('a', 64));
select throws_ok(format('update public.tills set min = %L where id = %L', 'MIN-LOCKED', :'ta1'),
  'P0001', 'till_registration_locked', 'MIN edit throws once the till has events');
select lives_ok(format('update public.tills set name = %L where id = %L', 'Renamed', :'ta1'),
  'renaming a till with events still works');

select * from finish();
rollback;
