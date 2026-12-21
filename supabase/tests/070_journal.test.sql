begin;
select plan(46);

-- Builds one core JournalEvent (camelCase) for the tests; rolled back with the transaction.
create function tests.ev(
  p_id uuid, p_biz uuid, p_store uuid, p_till uuid, p_seq int, p_prev text, p_hash text,
  p_type text default 'shift.opened', p_payload jsonb default '{"shiftId":"s1","openingFloat":10000}'::jsonb
) returns jsonb language sql as $$
  select jsonb_build_object(
    'eventId', p_id, 'businessId', p_biz, 'storeId', p_store, 'tillId', p_till, 'seq', p_seq,
    'type', p_type, 'schemaVersion', 1, 'occurredAt', '2026-12-05T12:00:00.000+08:00',
    'businessDate', '2026-12-05', 'actorId', '00000000-0000-4000-8000-0000000000aa',
    'training', false, 'payload', p_payload, 'prevHash', p_prev, 'hash', p_hash)
$$;

select tests.create_user('ua@x') as ua \gset
select tests.create_user('ub@x') as ub \gset
select tests.create_user('hubuser') as hu \gset
select gen_random_uuid() as a \gset
select gen_random_uuid() as b \gset
select gen_random_uuid() as sa1 \gset
select gen_random_uuid() as sa2 \gset
select gen_random_uuid() as sb1 \gset
select gen_random_uuid() as ta1 \gset
select gen_random_uuid() as ta1b \gset
select gen_random_uuid() as ta2 \gset
select gen_random_uuid() as tb1 \gset
select gen_random_uuid() as hub1 \gset
select gen_random_uuid() as e1 \gset
select gen_random_uuid() as e2 \gset
select gen_random_uuid() as e3 \gset
select gen_random_uuid() as e4 \gset
select gen_random_uuid() as e5 \gset
select repeat('0', 64) as g \gset
select gen_random_uuid() as e6 \gset
select repeat('d', 64) as h4 \gset

-- The cloud recomputes every hash, so accepted events carry real ones (app.event_hash is checked against core
-- in 075_event_hash.test.sql). h4 stays fake: it only appears on events that must be rejected or that are
-- never stored.
create function tests.evh(
  p_id uuid, p_biz uuid, p_store uuid, p_till uuid, p_seq int, p_prev text,
  p_type text default 'shift.opened', p_payload jsonb default '{"shiftId":"s1","openingFloat":10000}'::jsonb
) returns text language sql as $$
  select app.event_hash(tests.ev(p_id, p_biz, p_store, p_till, p_seq, p_prev, 'x', p_type, p_payload))
$$;
select tests.evh(:'e1', :'a', :'sa1', :'ta1', 1, :'g') as h1 \gset
select tests.evh(:'e2', :'a', :'sa1', :'ta1', 2, :'h1', 'sale.completed', '{"invoice":{"documentNo":"INV-0000000001"}}') as h2 \gset
select tests.evh(:'e3', :'a', :'sa1', :'ta1', 3, :'h2') as h3 \gset
select tests.evh(:'e4', :'a', :'sa1', :'ta1b', 1, :'g') as k1 \gset
select tests.evh(:'e5', :'a', :'sa1', :'ta1b', 2, :'k1') as k2 \gset
select tests.evh(:'e6', :'a', :'sa1', :'ta1b', 4, :'h3') as k4 \gset

insert into public.businesses (id, registered_name, tin, registered_address, vat_registered) values
  (:'a', 'Biz A', '123456789', 'Addr A', true), (:'b', 'Biz B', '987654321', 'Addr B', false);
insert into public.memberships (business_id, user_id, role) values (:'a', :'ua', 'owner'), (:'b', :'ub', 'owner');
insert into public.stores (id, business_id, name, address, branch_code) values
  (:'sa1', :'a', 'A1', 'x', '00001'), (:'sa2', :'a', 'A2', 'x', '00002'), (:'sb1', :'b', 'B1', 'x', '00001');
insert into public.tills (id, business_id, store_id, name, min, machine_serial_no, ptu_no) values
  (:'ta1', :'a', :'sa1', 'T1', 'MIN-A1', 'SN1', 'PTU1'),
  (:'ta1b', :'a', :'sa1', 'T1b', 'MIN-A1b', 'SN1b', 'PTU1b'),
  (:'ta2', :'a', :'sa2', 'T2', 'MIN-A2', 'SN2', 'PTU2'),
  (:'tb1', :'b', :'sb1', 'TB', 'MIN-B1', 'SNB', 'PTUB');

select has_table('public', 'journal_events', 'journal_events exists');
select is_empty($$select column_name from information_schema.columns
  where table_schema = 'public' and table_name = 'journal_events'
    and column_name in ('id', 'invoice_no', 'business_day')$$, 'no id / invoice_no / business_day columns');

-- Hub A1 pushes three events.
select tests.as_hub(:'hu', :'hub1', :'sa1', :'a');
select results_eq(
  format($q$select r ->> 'status' from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 1, %L, %L),
    tests.ev(%L, %L, %L, %L, 2, %L, %L, 'sale.completed', '{"invoice":{"documentNo":"INV-0000000001"}}'),
    tests.ev(%L, %L, %L, %L, 3, %L, %L)))) r$q$,
    :'e1', :'a', :'sa1', :'ta1', :'g', :'h1',
    :'e2', :'a', :'sa1', :'ta1', :'h1', :'h2',
    :'e3', :'a', :'sa1', :'ta1', :'h2', :'h3'),
  array['accepted', 'accepted', 'accepted'], 'three events accepted');
select is((select count(*)::int from public.journal_events), 3, 'hub sees its 3 events');
select results_eq(
  format($q$select r ->> 'status' from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 1, %L, %L)))) r$q$, :'e1', :'a', :'sa1', :'ta1', :'g', :'h1'),
  array['duplicate'], 're-push is duplicate');
select is((select count(*)::int from public.journal_events), 3, 'count still 3 after re-push');
select results_eq(
  format($q$select r ->> 'status' from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 1, %L, %L)))) r$q$, :'e1', :'a', :'sa1', :'ta1', :'g', :'h4'),
  array['conflict'], 'same id with a different hash is a conflict');
select is((select hash from public.journal_events where event_id = :'e1'), :'h1', 'stored hash unchanged');
select results_eq(
  format($q$select r ->> 'status' from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 2, %L, %L)))) r$q$, :'e4', :'a', :'sa1', :'ta1', :'h1', :'h4'),
  array['conflict'], 'same (till, seq) under another id is a conflict');

-- Rejections.
select results_eq(
  format($q$select (r ->> 'status') || ':' || (r ->> 'reason') from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 1, %L, %L)))) r$q$, :'e4', :'a', :'sa2', :'ta2', :'g', :'h1'),
  array['rejected:wrong_store'], 'hub A1 pushing for store A2 is rejected');
select results_eq(
  format($q$select (r ->> 'status') || ':' || (r ->> 'reason') from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 1, %L, %L)))) r$q$, :'e4', :'a', :'sa1', :'ta2', :'g', :'h1'),
  array['rejected:wrong_store'], 'till of another store of the business is rejected');
select results_eq(
  format($q$select (r ->> 'status') || ':' || (r ->> 'reason') from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 1, %L, %L)))) r$q$, :'e4', :'b', :'sa1', :'ta1b', :'g', :'h1'),
  array['rejected:wrong_store'], 'business B in the envelope is rejected');
select results_eq(
  format($q$select (r ->> 'status') || ':' || (r ->> 'reason') from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 1, %L, %L)))) r$q$, :'e4', :'a', :'sa1', gen_random_uuid(), :'g', :'h1'),
  array['rejected:unknown_till'], 'unknown till is rejected');
select results_eq(
  format($q$select (r ->> 'status') || ':' || (r ->> 'reason') from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 1, %L, %L, 'sale_completed')))) r$q$, :'e4', :'a', :'sa1', :'ta1b', :'g', :'h1'),
  array['rejected:invalid'], 'old type name sale_completed is rejected');
select results_eq(
  format($q$select (r ->> 'status') || ':' || (r ->> 'reason') from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    jsonb_set(tests.ev(%L, %L, %L, %L, 1, %L, %L), '{eventId}', to_jsonb(upper(%L)))))) r$q$, :'e4', :'a', :'sa1', :'ta1b', :'g', :'h1', :'e4'),
  array['rejected:invalid'], 'upper-case uuid is rejected (hash faithfulness)');
select results_eq(
  format($q$select (r ->> 'status') || ':' || (r ->> 'reason') from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 1, %L, %L) || '{"schemaVersion":2}'))) r$q$, :'e4', :'a', :'sa1', :'ta1b', :'g', :'h1'),
  array['rejected:invalid'], 'schemaVersion 2 is rejected');
select results_eq(
  format($q$select (r ->> 'status') || ':' || (r ->> 'reason') from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 1, %L, %L) || '{"occurredAt":"2026-12-05 12:00"}'))) r$q$, :'e4', :'a', :'sa1', :'ta1b', :'g', :'h1'),
  array['rejected:invalid'], 'occurredAt without ISO offset is rejected');
select results_eq(
  format($q$select (r ->> 'status') || ':' || (r ->> 'reason') from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 4, %L, %L)))) r$q$, :'e4', :'a', :'sa1', :'ta1', :'h1', :'h4'),
  array['rejected:chain_break'], 'prev_hash not matching stored seq-1 hash is a chain break');
select results_eq(
  format($q$select (r ->> 'status') || ':' || (r ->> 'reason') from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 1, %L, %L)))) r$q$, :'e4', :'a', :'sa1', :'ta1b', :'h1', :'h4'),
  array['rejected:chain_break'], 'seq 1 with a non-genesis prev is a chain break');
select results_eq(
  format($q$select (r ->> 'status') || ':' || (r ->> 'reason') from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(%L, %L, %L, %L, 5, %L, %L)))) r$q$, :'e4', :'a', :'sa1', :'ta1b', :'g', :'h4'),
  array['rejected:chain_break'], 'seq > 1 with a genesis prev is a chain break');
select throws_ok($q$select public.hub_push_events('{"a":1}'::jsonb)$q$, 'P0001', 'invalid_batch', 'non-array batch rejected');
select throws_ok(
  $q$select public.hub_push_events((select jsonb_agg('{}'::jsonb) from generate_series(1, 501)))$q$,
  'P0001', 'batch_too_large', 'more than 500 events raises batch_too_large');
select tests.as_owner();
select is((select count(*)::int from public.journal_events), 3, 'rejections stored nothing');
select is((select document_no from public.journal_events where event_id = :'e2'), 'INV-0000000001',
  'document_no filled from the invoice');
select is((select count(*)::int from public.journal_events where document_no is null), 2,
  'other events have no document_no');

-- Visibility.
select tests.as_user(:'ua');
select is((select count(*)::int from public.journal_events), 3, 'member of A sees A events');
select tests.as_user(:'ub');
select is((select count(*)::int from public.journal_events), 0, 'user B cannot see A events');
select tests.as_hub(:'hu', :'hub1', :'sa2', :'a');
select is((select count(*)::int from public.journal_events), 0, 'hub of A2 cannot see A1 events');

-- Append-only.
select tests.as_user(:'ua');
select throws_ok(format('update public.journal_events set training = true where event_id = %L', :'e1'),
  '42501', null, 'authenticated cannot update');
select throws_ok(format('delete from public.journal_events where event_id = %L', :'e1'),
  '42501', null, 'authenticated cannot delete');
select tests.as_service();
select throws_ok(format('update public.journal_events set training = true where event_id = %L', :'e1'),
  '42501', null, 'service cannot update');
select throws_ok(format('delete from public.journal_events where event_id = %L', :'e1'),
  '42501', null, 'service cannot delete');
select tests.as_owner();
select throws_ok(format('update public.journal_events set training = true where event_id = %L', :'e1'),
  'P0001', 'journal_append_only', 'owner cannot update');
select throws_ok(format('delete from public.journal_events where event_id = %L', :'e1'),
  'P0001', 'journal_append_only', 'owner cannot delete');
select throws_ok('truncate public.journal_events', null, null, 'owner cannot truncate (append-only trigger or the z_readings FK)');

-- Fetch.
select tests.as_hub(:'hu', :'hub1', :'sa1', :'a');
select is((select jsonb_array_length(public.hub_fetch_events(0, 2) -> 'events')), 2, 'first page has 2 events');
select is((select (public.hub_fetch_events(0, 2) -> 'next') is not null
  and jsonb_typeof(public.hub_fetch_events(0, 2) -> 'next') = 'number'), true, 'first page has a next cursor');
select is((select jsonb_array_length(public.hub_fetch_events((public.hub_fetch_events(0, 2) ->> 'next')::bigint, 2) -> 'events')),
  1, 'second page has the last event');
select is((select jsonb_typeof(public.hub_fetch_events((public.hub_fetch_events(0, 2) ->> 'next')::bigint, 2) -> 'next')),
  'null', 'last page has next null');
select is((public.hub_fetch_events(0, 10) -> 'events' -> 0),
  tests.ev(:'e1', :'a', :'sa1', :'ta1', 1, :'g', :'h1'),
  'fetched envelope equals the pushed envelope (same keys, original occurredAt)');
select tests.as_user(:'ua');
select throws_ok('select public.hub_fetch_events(0, 10)', '42501', 'not_a_hub', 'fetch needs a hub') ;

-- Cursors: ta1 has 1..3, ta1b gets 1, 2, 4.
select tests.as_hub(:'hu', :'hub1', :'sa1', :'a');
select is((select jsonb_agg(r) from jsonb_array_elements(public.hub_till_cursors()) r where r ->> 'tillId' = :'ta1'),
  jsonb_build_array(jsonb_build_object('tillId', :'ta1'::uuid, 'contiguousSeq', 3)), 'cursor 3 for seqs 1-3');
select is((select count(*)::int from jsonb_array_elements(public.hub_push_events(jsonb_build_array(
    tests.ev(:'e4', :'a', :'sa1', :'ta1b', 1, :'g', :'k1'),
    tests.ev(:'e5', :'a', :'sa1', :'ta1b', 2, :'k1', :'k2'),
    tests.ev(:'e6', :'a', :'sa1', :'ta1b', 4, :'h3', :'k4')))) r
  where r ->> 'status' = 'accepted'), 3, 'seqs 1, 2, 4 accepted (gap allowed, reported by cursor)');
select is((select (r ->> 'contiguousSeq')::int from jsonb_array_elements(public.hub_till_cursors()) r where r ->> 'tillId' = :'ta1b'),
  2, 'cursor 2 for seqs 1, 2, 4');
select tests.as_user(:'ua');
select throws_ok('select public.hub_till_cursors()', '42501', 'not_a_hub', 'cursors need a hub');

-- MIN lock.
select tests.as_owner();
select throws_ok(format('update public.tills set min = %L where id = %L', 'MIN-NEW', :'ta1'),
  'P0001', 'till_registration_locked', 'MIN locked once the till has events');

select * from finish();
rollback;
