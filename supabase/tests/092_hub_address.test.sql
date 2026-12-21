begin;
select plan(11);

select tests.create_user('ua@x') as ua \gset
select tests.create_user('hub-u1@hubs.invalid') as u1 \gset
select tests.create_user('hub-u2@hubs.invalid') as u2 \gset
select gen_random_uuid() as a \gset
select gen_random_uuid() as sa1 \gset
select gen_random_uuid() as sa2 \gset
select gen_random_uuid() as h1 \gset
select gen_random_uuid() as h2 \gset

insert into public.businesses (id, registered_name, tin, registered_address, vat_registered)
  values (:'a', 'Biz A', '123456789', 'Addr A', true);
insert into public.memberships (business_id, user_id, role) values (:'a', :'ua', 'owner');
insert into public.stores (id, business_id, name, address, branch_code) values
  (:'sa1', :'a', 'A1', 'x', '00001'), (:'sa2', :'a', 'A2', 'x', '00002');
insert into public.hubs (id, business_id, store_id, auth_user_id, hostname) values
  (:'h1', :'a', :'sa1', :'u1', 'h-aaaa1111.hub.example.invalid'),
  (:'h2', :'a', :'sa2', :'u2', 'h-bbbb2222.hub.example.invalid');

select tests.as_hub(:'u1', :'h1', :'sa1', :'a');
select is(public.hub_self() ->> 'hostname', 'h-aaaa1111.hub.example.invalid', 'hub_self returns own hostname');
select is(public.hub_self() ->> 'hubId', :'h1', 'hub_self returns own hub id');
select is(public.hub_self() ->> 'storeId', :'sa1', 'hub_self returns own store id');

select tests.as_user(:'ua');
select throws_ok('select public.hub_self()', '42501', 'not_a_hub', 'a user is not a hub (hub_self)');
select throws_ok('select public.hub_record_lan_ip(''192.168.1.10'')', '42501', 'not_a_hub', 'a user cannot record a LAN ip');

select tests.as_hub(:'u1', :'h1', :'sa1', :'a');
select lives_ok('select public.hub_record_lan_ip(''192.168.1.10'')', 'private ip accepted');
select throws_ok('select public.hub_record_lan_ip(''8.8.8.8'')', 'P0001', 'lan_ip_not_private', 'public ip rejected');
select throws_ok('select public.hub_record_lan_ip(''fd00::1'')', 'P0001', 'lan_ip_not_private', 'IPv6 rejected');

select tests.as_owner();
select is((select host(lan_ip) from public.hubs where id = :'h1'), '192.168.1.10', 'own lan_ip stored');
select is((select last_seen_at is not null from public.hubs where id = :'h1'), true, 'last_seen_at set');
select is((select count(*)::int from public.hubs where lan_ip is not null and id <> :'h1'), 0, 'other hubs untouched');

select * from finish();
rollback;
