begin;
select plan(21);

select tests.create_user('ua@x') as ua \gset
select tests.create_user('pa@x') as pa \gset
select tests.create_user('hub-a1@hubs.invalid') as h1 \gset
select tests.create_user('hub-a2@hubs.invalid') as h2 \gset
select gen_random_uuid() as a \gset
select gen_random_uuid() as ha1 \gset
select gen_random_uuid() as ha2 \gset
select gen_random_uuid() as sa1 \gset
select gen_random_uuid() as sa2 \gset
select repeat('a', 64) as s1 \gset
select repeat('b', 64) as s2 \gset

insert into public.businesses (id, registered_name, tin, registered_address, vat_registered)
  values (:'a', 'Biz A', '123456789', 'Addr A', true);
insert into public.memberships (business_id, user_id, role) values (:'a', :'ua', 'owner');
insert into public.platform_admins (user_id) values (:'pa');
insert into public.stores (id, business_id, name, address, branch_code) values
  (:'sa1', :'a', 'A1', 'x', '00001'), (:'sa2', :'a', 'A2', 'x', '00002');
insert into public.hub_release_channels (channel, version, path, sha256, signature, min_helper_version) values
  ('stable', '1.0.0', 'stable/hub-1.0.0.tar.gz', :'s1', 'sig-stable', '1.0.0'),
  ('pilot', '1.1.0', 'pilot/hub-1.1.0.tar.gz', :'s2', 'sig-pilot', '1.0.0');
insert into storage.objects (bucket_id, name) values
  ('hub-releases', 'stable/hub-1.0.0.tar.gz'),
  ('hub-snapshots', :'sa2' || '/seed.sqlite');

select throws_ok('insert into public.hub_release_channels values ($$x$$, $$1$$, $$p$$, $$nothex$$, $$s$$, $$1$$)',
  '23514', null, 'sha256 must be 64 lowercase hex');

-- Release lookup
select tests.as_hub(:'h1', :'ha1', :'sa1', :'a');
select is(public.hub_latest_release() ->> 'version', '1.0.0', 'hub reads its stable release');
select is(public.hub_latest_release() -> 'path', '"stable/hub-1.0.0.tar.gz"'::jsonb, 'path returned');
select is(public.hub_latest_release() ->> 'sha256', :'s1', 'sha256 returned');
select is(public.hub_latest_release() ->> 'signature', 'sig-stable', 'signature returned');
select is(public.hub_latest_release('pilot') ->> 'version', '1.1.0', 'explicit channel overrides');
select throws_ok($$select public.hub_latest_release('nope')$$, 'P0002', 'release_not_found', 'unknown channel');
select throws_ok('select * from public.hub_release_channels', '42501', null, 'hub cannot read the channel table directly');

select tests.as_owner();
update public.hubs set release_channel = 'pilot' where id = :'ha1';
select tests.as_hub(:'h1', :'ha1', :'sa1', :'a');
select is(public.hub_latest_release() ->> 'version', '1.1.0', 'moving the store to pilot changes its release');

select tests.as_user(:'ua');
select throws_ok('select public.hub_latest_release()', '42501', 'not_a_hub', 'a user gets not_a_hub');
select tests.as_anon();
select throws_ok('select public.hub_latest_release()', '42501', null, 'anon cannot call it');

-- Storage as hub A1
select tests.as_hub(:'h1', :'ha1', :'sa1', :'a');
select is((select count(*)::int from storage.objects where bucket_id = 'hub-releases'), 1, 'hub reads release objects');
select throws_ok(format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'hub-snapshots', :'sa2' || '/x.sqlite'),
  '42501', null, 'hub A1 cannot upload under A2');
select lives_ok(format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'hub-snapshots', :'sa1' || '/x.sqlite'),
  'hub A1 uploads under A1');
select is((select count(*)::int from storage.objects where bucket_id = 'hub-snapshots'), 1, 'hub reads back only its own store snapshots');
update storage.objects set name = :'sa1' || '/y.sqlite' where bucket_id = 'hub-snapshots';
delete from storage.objects where bucket_id = 'hub-snapshots';
select tests.as_owner();
select is((select count(*)::int from storage.objects where name = :'sa1' || '/x.sqlite'), 1, 'update and delete by the hub changed nothing');

-- Other readers
select tests.as_user(:'ua');
select is((select count(*)::int from storage.objects where bucket_id = 'hub-snapshots'), 0, 'business owner sees no snapshots');
select is((select count(*)::int from storage.objects where bucket_id = 'hub-releases'), 0, 'business owner sees no releases');
select tests.as_user(:'pa');
select is((select count(*)::int from storage.objects where bucket_id = 'hub-snapshots'), 2, 'platform admin reads snapshots');
select tests.as_anon();
select is((select count(*)::int from storage.objects), 0, 'anon sees no objects');
select tests.as_hub(:'h2', :'ha2', :'sa2', :'a');
select is((select count(*)::int from storage.objects where name = :'sa1' || '/x.sqlite'), 0, 'hub A2 cannot read A1 snapshots');

select * from finish();
rollback;
