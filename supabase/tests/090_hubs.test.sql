begin;
select plan(46);

-- One core JournalEvent for the tests; rolled back with the transaction.
create function tests.ev(
  p_id uuid, p_biz uuid, p_store uuid, p_till uuid, p_seq int, p_prev text, p_hash text
) returns jsonb language sql as $$
  select jsonb_build_object(
    'eventId', p_id, 'businessId', p_biz, 'storeId', p_store, 'tillId', p_till, 'seq', p_seq,
    'type', 'shift.opened', 'schemaVersion', 1, 'occurredAt', '2026-12-05T12:00:00.000+08:00',
    'businessDate', '2026-12-05', 'actorId', '00000000-0000-4000-8000-0000000000aa',
    'training', false, 'payload', '{"shiftId":"s1","openingFloat":10000}'::jsonb,
    'prevHash', p_prev, 'hash', p_hash)
$$;

-- A hub JWT used as-is (an old box keeps presenting its old token); unlike tests.as_hub it never touches hubs.
create function tests.as_hub_token(uid uuid, hub uuid, store uuid, business uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', uid, 'role', 'authenticated', 'app_metadata',
      jsonb_build_object('kind', 'hub', 'hub_id', hub, 'store_id', store, 'business_id', business))::text, true);
  execute 'set local role authenticated';
end
$$;

select tests.create_user('ua@x') as ua \gset
select tests.create_user('ub@x') as ub \gset
select tests.create_user('pa@x') as pa \gset
select tests.create_user('hub-u1@hubs.invalid') as u1 \gset
select tests.create_user('hub-u2@hubs.invalid') as u2 \gset
select tests.create_user('hub-u3@hubs.invalid') as u3 \gset
select gen_random_uuid() as a \gset
select gen_random_uuid() as b \gset
select gen_random_uuid() as sa1 \gset
select gen_random_uuid() as sa2 \gset
select gen_random_uuid() as sb1 \gset
select gen_random_uuid() as ta1 \gset
select gen_random_uuid() as e1 \gset
select gen_random_uuid() as e2 \gset
select repeat('0', 64) as g \gset
-- The cloud recomputes every hash, so the accepted events carry real ones (app.event_hash is checked against
-- core in 075_event_hash.test.sql).
select app.event_hash(tests.ev(:'e1', :'a', :'sa1', :'ta1', 1, :'g', 'x')) as h1 \gset
select app.event_hash(tests.ev(:'e2', :'a', :'sa1', :'ta1', 2, :'h1', 'x')) as h2 \gset

insert into public.businesses (id, registered_name, tin, registered_address, vat_registered) values
  (:'a', 'Biz A', '123456789', 'Addr A', true), (:'b', 'Biz B', '987654321', 'Addr B', false);
insert into public.memberships (business_id, user_id, role) values (:'a', :'ua', 'owner'), (:'b', :'ub', 'owner');
insert into public.platform_admins (user_id) values (:'pa');
insert into public.stores (id, business_id, name, address, branch_code) values
  (:'sa1', :'a', 'A1', 'x', '00001'), (:'sa2', :'a', 'A2', 'x', '00002'), (:'sb1', :'b', 'B1', 'x', '00001');
insert into public.tills (id, business_id, store_id, name, min, machine_serial_no, ptu_no) values
  (:'ta1', :'a', :'sa1', 'T1', 'MIN-A1', 'SN1', 'PTU1');

select has_table('public', 'hubs', 'hubs exists');

-- Issue a claim code
select tests.as_user(:'ua');
select public.hub_issue_claim_code(:'sa1', 'pos-base.invalid') as issued \gset
select ok((:'issued'::jsonb ->> 'claimCode') ~ '^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$', 'claim code is XXXXX-XXXXX in the Crockford alphabet');
select ok((:'issued'::jsonb ->> 'hostname') ~ '^h-[0-9a-hjkmnp-tv-z]{8}\.hub\.', 'hostname is h-<8 base32>.hub.<domain>');
select is(:'issued'::jsonb ->> 'hostname', (select hostname from public.hubs where store_id = :'sa1'), 'hostname matches the hubs row');
select (:'issued'::jsonb ->> 'claimCode') as code1, (:'issued'::jsonb ->> 'hubId') as hub \gset

select tests.as_owner();
select is((select claim_code_hash from public.hubs where id = :'hub'), app.pairing_code_hash(:'code1'), 'only the hash of the code is stored');
select ok((select claim_code_expires_at from public.hubs where id = :'hub') between now() + interval '23 hours' and now() + interval '25 hours', 'expiry is about 24h ahead');

-- Authorization
select tests.as_user(:'ub');
select throws_ok(format('select public.hub_issue_claim_code(%L, %L)', :'sa1', 'pos-base.invalid'), '42501', 'not_authorized', 'owner of B cannot issue for A1');
select is((select count(*)::int from public.hubs), 0, 'members of B cannot see the hubs of A');
select tests.as_user(:'ua');
select throws_ok(format('select public.hub_issue_claim_code(%L, %L)', gen_random_uuid(), 'pos-base.invalid'), 'P0002', 'store_not_found', 'unknown store');
select throws_ok('select claim_code_hash from public.hubs', '42501', null, 'authenticated cannot read claim_code_hash');
select is((select count(*)::int from public.hubs where store_id = :'sa1'), 1, 'members see their hub (other columns)');
select throws_ok(format('select public.hub_claim(%L, %L)', :'code1', '10.0.0.1'), '42501', null, 'authenticated cannot call hub_claim');
select throws_ok(format('select public.hub_set_auth_user(%L, %L)', :'hub', :'u1'), '42501', null, 'authenticated cannot call hub_set_auth_user');
select throws_ok('select * from public.hub_claim_attempts', '42501', null, 'hub_claim_attempts is closed to authenticated');
select tests.as_user(:'pa');
select is((select count(*)::int from public.hubs where store_id = :'sa1'), 1, 'platform admin sees the hub');

-- First claim
select tests.as_service();
select public.hub_claim(:'code1', '10.0.0.1') as c1 \gset
select is(:'c1'::jsonb ->> 'status', 'ok', 'claim with the code succeeds');
select is((:'c1'::jsonb ->> 'storeId')::uuid, :'sa1'::uuid, 'claim returns the store');
select is(:'c1'::jsonb -> 'previousAuthUserId', 'null'::jsonb, 'first claim has no previous auth user');
select is(public.hub_claim(:'code1', '10.0.0.1') ->> 'status', 'invalid', 'the same code a second time is invalid');
select public.hub_set_auth_user(:'hub', :'u1');

select tests.as_owner();
select is((select claim_code_hash from public.hubs where id = :'hub'), null, 'claim clears the code hash');
select is((select array_agg(action order by action) from public.hub_credentials_log where hub_id = :'hub'),
  array['claim', 'credential-issued', 'issue-claim-code']::text[], 'issue, claim and credential-issued are logged');
select throws_ok('update public.hub_credentials_log set action = $$x$$', 'P0001', 'hub_log_append_only', 'log cannot be updated');
select throws_ok('delete from public.hub_credentials_log', 'P0001', 'hub_log_append_only', 'log cannot be deleted');

-- Hub U1 works and pushes a journal event
select tests.as_hub(:'u1', :'hub', :'sa1', :'a');
select is((select count(*)::int from public.hubs), 1, 'a hub sees its own row only');
select results_eq(
  format($q$select r ->> 'status' from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 1, %L, %L)))) r$q$, :'e1', :'a', :'sa1', :'ta1', :'g', :'h1'),
  array['accepted'], 'hub U1 pushes an event');

-- Replace hub: new code, claim, new auth user
select tests.as_user(:'ua');
select public.hub_issue_claim_code(:'sa1', 'pos-base.invalid') as issued2 \gset
select is(:'issued2'::jsonb ->> 'hostname', :'issued'::jsonb ->> 'hostname', 'replace keeps the hostname');
select (:'issued2'::jsonb ->> 'claimCode') as code2 \gset
select tests.as_service();
select public.hub_claim(:'code2', '10.0.0.1') as c2 \gset
select is((:'c2'::jsonb ->> 'previousAuthUserId')::uuid, :'u1'::uuid, 'second claim reports the previous auth user');
select public.hub_set_auth_user(:'hub', :'u2');

-- Review Focus 5: the old box (U1, token still unexpired) is cut off at its next call
select tests.as_hub_token(:'u1', :'hub', :'sa1', :'a');
select throws_ok('select public.hub_masterdata(0)', '42501', 'not_a_hub', 'old hub: hub_masterdata refused');
select throws_ok('select public.hub_push_events(jsonb_build_array())', '42501', 'not_a_hub', 'old hub: hub_push_events refused');
select is((select count(*)::int from public.journal_events), 0, 'old hub: journal is invisible to it');
select is((select count(*)::int from public.hubs), 0, 'old hub: its hubs row is invisible too');
select tests.as_owner();
select is((select count(*)::int from public.journal_events where event_id = :'e1'), 1, 'the event uploaded before the replacement is still there');

-- The new box works at once
select tests.as_hub_token(:'u2', :'hub', :'sa1', :'a');
select results_eq(
  format($q$select r ->> 'status' from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 2, %L, %L)))) r$q$, :'e2', :'a', :'sa1', :'ta1', :'h1', :'h2'),
  array['accepted'], 'new hub U2 pushes at once');
select is((select count(*)::int from public.journal_events), 2, 'new hub sees both events');

-- Forged claims for another store do not work even with the right user
select tests.as_hub_token(:'u2', :'hub', :'sb1', :'b');
select throws_ok('select public.hub_masterdata(0)', '42501', 'not_a_hub', 'token claims must match the hubs row');

-- Revoke
select tests.as_user(:'ub');
select throws_ok(format('select public.hub_revoke(%L)', :'sa1'), '42501', 'not_authorized', 'owner of B cannot revoke A1');
select tests.as_user(:'ua');
select throws_ok(format('select public.hub_revoke(%L)', :'sa2'), 'P0002', 'hub_not_found', 'store without a hub');
select public.hub_revoke(:'sa1') as rv \gset
select is((:'rv'::jsonb ->> 'authUserId')::uuid, :'u2'::uuid, 'revoke returns the auth user to ban');
select tests.as_owner();
select isnt((select revoked_at from public.hubs where id = :'hub'), null, 'revoke sets revoked_at');
select tests.as_hub_token(:'u2', :'hub', :'sa1', :'a');
select throws_ok('select public.hub_masterdata(0)', '42501', 'not_a_hub', 'revoked hub is cut off');
select tests.as_service();
select public.hub_set_auth_user(:'hub', :'u3');
select tests.as_owner();
select is((select revoked_at from public.hubs where id = :'hub'), null, 'a new credential re-enables a revoked hub');

-- Rate limit, expiry, bad characters
select tests.as_user(:'ua');
select public.hub_issue_claim_code(:'sa1', 'pos-base.invalid') ->> 'claimCode' as code3 \gset
select tests.as_service();
select is((select count(*)::int from generate_series(1, 10) n where public.hub_claim('ZZZZZ-ZZZZZ', '10.9.9.9') ->> 'status' = 'invalid'), 10, 'ten bad claims are invalid');
select is(public.hub_claim('ZZZZZ-ZZZZZ', '10.9.9.9') ->> 'status', 'rate_limited', 'the eleventh from one IP is rate limited');
select is(public.hub_claim(:'code3', '10.9.9.9') ->> 'status', 'rate_limited', 'even a good code is refused while rate limited');
select is(public.hub_claim('!!!', '10.8.8.8') ->> 'status', 'invalid', 'invalid characters count as a failure');
select tests.as_owner();
update public.hubs set claim_code_expires_at = now() - interval '1 minute' where id = :'hub';
select tests.as_service();
select is(public.hub_claim(:'code3', '10.7.7.7') ->> 'status', 'invalid', 'expired code is invalid');

select * from finish();
rollback;
