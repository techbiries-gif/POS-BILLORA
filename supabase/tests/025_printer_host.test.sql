-- Printer host rule (round 7 decision #3): app.is_private_printer_host and the printers_check_host
-- trigger. The case table below is apps/print-helper/contract/cases/private-hosts.json verbatim;
-- packages/core/test/private-host.test.ts fails if the two drift apart.
begin;
select plan(58);

select ok(to_regprocedure('app.is_private_printer_host(text)') is not null, 'rule function exists');

create temp table host_cases (host text, expected boolean);
insert into host_cases values
  ('192.168.1.50', true),
  ('192.168.0.1', true),
  ('10.0.0.1', true),
  ('10.255.255.255', true),
  ('172.16.0.1', true),
  ('172.31.255.254', true),
  ('172.15.0.1', false),
  ('172.32.0.1', false),
  ('169.254.10.20', true),
  ('169.253.10.20', false),
  ('8.8.8.8', false),
  ('192.169.1.1', false),
  ('11.0.0.1', false),
  ('127.0.0.1', false),
  ('127.1.2.3', false),
  ('0.0.0.0', false),
  ('255.255.255.255', false),
  ('localhost', false),
  ('LOCALHOST', false),
  ('192.168.1.256', false),
  ('010.0.0.1', false),
  ('192.168.01.1', false),
  ('192.168.1', false),
  ('192.168.1.1.1', false),
  ('192.168.1.', false),
  (' 192.168.1.1', false),
  ('printer.local', true),
  ('Printer-1.LOCAL', true),
  ('kitchen.printer.local', true),
  ('local', false),
  ('.local', false),
  ('printer.local.', false),
  ('-bad.local', false),
  ('pri nter.local', false),
  ('printer.local.evil.com', false),
  ('printer.example.com', false),
  ('printer', false),
  ('', false),
  ('fe80::1', true),
  ('FE80::abcd:1', true),
  ('febf::1', true),
  ('fec0::1', false),
  ('fc00::1', true),
  ('fd12:3456:789a::1', true),
  ('fe00::1', false),
  ('::1', false),
  ('::', false),
  ('::ffff:192.168.1.1', false),
  ('2001:db8::1', false),
  ('fe80::zz', false);

select is(app.is_private_printer_host(c.host), c.expected, 'host ' || quote_literal(c.host) || ' -> ' || c.expected)
  from host_cases c;

select is(app.is_private_printer_host(null), false, 'null host is refused');
select is(app.is_private_printer_host(repeat('a', 250) || '.local'), false, 'over 253 characters is refused');

select gen_random_uuid() as a \gset
select gen_random_uuid() as s \gset
insert into public.businesses (id, registered_name, tin, registered_address, vat_registered)
  values (:'a', 'Biz A', '123456789', 'Addr A', true);
insert into public.stores (id, business_id, name, address, branch_code) values (:'s', :'a', 'S', 'x', '00001');

select lives_ok(
  format('insert into public.printers (business_id, store_id, name, host) values (%L, %L, %L, %L)', :'a', :'s', 'ok', '192.168.1.50'),
  'private host can be inserted');
select throws_ok(
  format('insert into public.printers (business_id, store_id, name, host) values (%L, %L, %L, %L)', :'a', :'s', 'bad', '8.8.8.8'),
  'P0001', 'printer_host_not_private', 'public host is refused on insert');
select throws_ok(
  format('update public.printers set host = %L where name = %L', '127.0.0.1', 'ok'),
  'P0001', 'printer_host_not_private', 'public host is refused on update');

-- A legacy row with a public host stays editable until its host changes.
alter table public.printers disable trigger printers_check_host;
insert into public.printers (business_id, store_id, name, host) values (:'a', :'s', 'legacy', 'printer.example.com');
alter table public.printers enable trigger printers_check_host;
select lives_ok(format('update public.printers set active = false where name = %L', 'legacy'),
  'legacy row can be deactivated without touching the host');
select throws_ok(format('update public.printers set host = %L where name = %L', 'other.example.com', 'legacy'),
  'P0001', 'printer_host_not_private', 'legacy row cannot move to another public host');

select * from finish();
rollback;
