-- Retiring a till: states, audit trail, automatic completion through hub_push_events, support override,
-- hub reports and the back office overview.
begin;
select plan(103);

select tests.create_user('ua@x') as ua \gset
select tests.create_user('uad@x') as uad \gset
select tests.create_user('ub@x') as ub \gset
select tests.create_user('pa@x') as pa \gset
select tests.create_user('hu1@x') as hu1 \gset
select tests.create_user('hu2@x') as hu2 \gset
select gen_random_uuid() as a \gset
select gen_random_uuid() as b \gset
select gen_random_uuid() as sa1 \gset
select gen_random_uuid() as sa2 \gset
select gen_random_uuid() as sb1 \gset
select gen_random_uuid() as hub1 \gset
select gen_random_uuid() as hub2 \gset
select gen_random_uuid() as t1 \gset
select gen_random_uuid() as t2 \gset
select gen_random_uuid() as t3 \gset
select gen_random_uuid() as t4 \gset
select gen_random_uuid() as t5 \gset
select gen_random_uuid() as t6 \gset
select gen_random_uuid() as t7 \gset
select gen_random_uuid() as t8 \gset
select gen_random_uuid() as tb1 \gset

insert into public.businesses (id, registered_name, tin, registered_address, vat_registered) values
  (:'a', 'Biz A', '123456789', 'Addr A', true), (:'b', 'Biz B', '987654321', 'Addr B', false);
insert into public.memberships (business_id, user_id, role) values
  (:'a', :'ua', 'owner'), (:'a', :'uad', 'admin'), (:'b', :'ub', 'owner');
insert into public.platform_admins (user_id) values (:'pa');
insert into public.platform_settings (supplier_name, supplier_address, supplier_tin, accreditation_no,
  accreditation_issued_on) values ('Supplier', 'Addr', '333333333', 'ACC-1', '2026-01-01')
  on conflict (id) do nothing;
insert into public.stores (id, business_id, name, address, branch_code) values
  (:'sa1', :'a', 'A1', 'x', '00001'), (:'sa2', :'a', 'A2', 'x', '00002'), (:'sb1', :'b', 'B1', 'x', '00001');
insert into public.tills (id, business_id, store_id, name, min, machine_serial_no, ptu_no) values
  (:'t1', :'a', :'sa1', 'T1', 'MIN-1', 'SN1', 'PTU1'),
  (:'t2', :'a', :'sa1', 'T2', 'MIN-2', 'SN2', 'PTU2'),
  (:'t3', :'a', :'sa1', 'T3', 'MIN-3', 'SN3', 'PTU3'),
  (:'t4', :'a', :'sa1', 'T4', 'MIN-4', 'SN4', 'PTU4'),
  (:'t5', :'a', :'sa1', 'T5', 'MIN-5', 'SN5', 'PTU5'),
  (:'t6', :'a', :'sa1', 'T6', 'MIN-6', 'SN6', 'PTU6'),
  (:'t7', :'a', :'sa1', 'T7', 'MIN-7', 'SN7', 'PTU7'),
  (:'t8', :'a', :'sa2', 'T8', 'MIN-8', 'SN8', 'PTU8'),
  (:'tb1', :'b', :'sb1', 'TB', 'MIN-B', 'SNB', 'PTUB');

-- Event builders. The cloud recomputes every hash, so these build events with REAL hashes
-- (app.event_hash, checked against core in 075_event_hash.test.sql). Event ids and hashes are deterministic
-- per (till, seq, type), so a later call that starts after a gap points back at exactly the hash the earlier
-- call's event has; p_salt gives the same (till, seq) another event id.
create temp table tl (till uuid primary key, biz uuid not null, store uuid not null);
insert into tl select id, business_id, store_id from public.tills;
grant all on tl to public;
create function tests.hh(p_till uuid, p_seq int) returns text language sql immutable as $$
  select case when p_seq = 0 then repeat('0', 64)
    else md5(p_till::text || p_seq) || md5(p_seq || p_till::text) end
$$;
create function tests.ev_at(p_till uuid, p_seq int, p_prev text, p_type text default 'shift.opened', p_salt text default '')
returns jsonb language sql as $$
  select jsonb_build_object(
    'eventId', md5(p_till::text || ':' || p_seq || ':' || p_type || ':' || p_salt)::uuid,
    'businessId', l.biz, 'storeId', l.store, 'tillId', p_till, 'seq', p_seq,
    'type', p_type, 'schemaVersion', 1,
    'occurredAt', '2026-12-10T12:00:00.000+08:00', 'businessDate', '2026-12-10',
    'actorId', '00000000-0000-4000-8000-0000000000aa', 'training', false,
    'payload', case when p_type = 'till.retired'
      then '{"lastInvoiceDocumentNo":null}'::jsonb else '{"shiftId":"s1","openingFloat":0}'::jsonb end,
    'prevHash', p_prev)
  from tl l where l.till = p_till
$$;
-- The hash an ordinary (shift.opened) event at p_seq would have, whether or not it was ever pushed.
create function tests.vhash(p_till uuid, p_seq int) returns text language plpgsql as $$
declare h text := repeat('0', 64);
begin
  for i in 1..p_seq loop
    h := app.event_hash(tests.ev_at(p_till, i, h));
  end loop;
  return h;
end $$;
-- Events seq p_from..p_to; the last one has type p_last_type. The first points back at the stored seq-1 if
-- there is one, else at the hash an ordinary seq-1 event would have.
create function tests.chain(p_till uuid, p_from int, p_to int, p_last_type text default 'shift.opened',
  p_salt text default '')
returns jsonb language plpgsql security definer as $$
declare
  prev text;
  e jsonb;
  out jsonb := '[]'::jsonb;
begin
  select j.hash into prev from public.journal_events j where j.till_id = p_till and j.seq = p_from - 1;
  if prev is null then prev := tests.vhash(p_till, p_from - 1); end if;
  for s in p_from..p_to loop
    e := tests.ev_at(p_till, s, prev, case when s = p_to then p_last_type else 'shift.opened' end, p_salt);
    prev := app.event_hash(e);
    out := out || jsonb_build_array(e || jsonb_build_object('hash', prev));
  end loop;
  return out;
end $$;
create function tests.push(p_events jsonb) returns text language sql as $$
  select string_agg((r ->> 'status') || coalesce(':' || (r ->> 'reason'), ''), ',' order by ord)
  from jsonb_array_elements(public.hub_push_events(p_events)) with ordinality x(r, ord)
$$;
create function tests.rename_till(p_till uuid) returns int language plpgsql as $$
declare n int;
begin
  update public.tills set name = 'renamed' where id = p_till;
  get diagnostics n = row_count;
  return n;
end $$;
create function tests.status_of(p_till uuid) returns text language sql as $$
  select status from public.tills where id = p_till
$$;
create function tests.audit_count(p_till uuid) returns int language sql as $$
  select count(*)::int from public.till_status_events where till_id = p_till
$$;

-- 1. Structure and defaults (as owner) -------------------------------------------------------------------
select has_table('public', 'till_status_events', 'till_status_events exists');
select has_table('public', 'till_sync_reports', 'till_sync_reports exists');
select is((select count(*)::int from public.tills where status = 'active' and active), 9,
  'new tills are active, and active is derived from status');
select throws_ok(
  format($q$insert into public.tills (business_id, store_id, name, min, machine_serial_no, ptu_no, status)
    values (%L, %L, 'x', 'MIN-X', 'SNX', 'PTUX', 'gone')$q$, :'a', :'sa1'),
  '23514', null, 'status must be active, retiring or retired');
select throws_ok(
  format($q$update public.tills set status = 'retired' where id = %L$q$, :'t1'),
  '23514', null, 'retired needs retired_at and retired_by');

-- 2. Who may do what ----------------------------------------------------------------------------------------
select tests.as_anon();
select throws_ok(format($q$select public.retire_till(%L)$q$, :'t1'), '42501', null, 'anon cannot retire_till');
select throws_ok(format($q$select public.cancel_till_retire(%L)$q$, :'t1'), '42501', null, 'anon cannot cancel_till_retire');
select throws_ok(format($q$select public.support_force_retire_till(%L, 'a long enough reason')$q$, :'t1'),
  '42501', null, 'anon cannot force retire');
select throws_ok(format($q$select public.support_reopen_till(%L, 'a long enough reason')$q$, :'t1'),
  '42501', null, 'anon cannot reopen');
select throws_ok(format($q$select * from public.till_sync_overview(%L)$q$, :'sa1'), '42501', null, 'anon cannot read the overview');
select throws_ok($q$select public.hub_report_tills('[]'::jsonb)$q$, '42501', null, 'anon cannot report');

select tests.as_user(:'ub');
select throws_ok(format($q$select public.retire_till(%L)$q$, :'t1'), '42501', 'not_authorized',
  'owner of another business cannot retire the till');
select throws_ok(format($q$select public.retire_till(%L)$q$, gen_random_uuid()), 'P0002', 'till_not_found', 'unknown till');

select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select throws_ok(format($q$select public.retire_till(%L)$q$, :'t1'), '42501', 'not_authorized', 'a hub cannot retire a till');
select is(tests.rename_till(:'t1'), 0, 'hub cannot update tills (RLS hides them)');

select tests.as_user(:'ua');
select throws_ok(format($q$update public.tills set status = 'retired' where id = %L$q$, :'t1'), '42501', null,
  'owner cannot write status directly');
select throws_ok(format($q$update public.tills set retired_by = 'till' where id = %L$q$, :'t1'), '42501', null,
  'owner cannot write the retire columns directly');
select lives_ok(format($q$update public.tills set name = 'T1 renamed' where id = %L$q$, :'t1'),
  'owner can still edit ordinary till fields');
select throws_ok(format($q$select public.support_force_retire_till(%L, 'a long enough reason')$q$, :'t1'),
  '42501', 'not_authorized', 'owner cannot force retire');
select throws_ok(format($q$select public.support_reopen_till(%L, 'a long enough reason')$q$, :'t1'),
  '42501', 'not_authorized', 'owner cannot reopen');

-- 3. active -> retiring -> active ------------------------------------------------------------------------------
select lives_ok(format($q$select public.retire_till(%L)$q$, :'t1'), 'owner retires a till');
select is(tests.status_of(:'t1'), 'retiring', 't1 is retiring');
select ok((select retiring_since is not null and active from public.tills where id = :'t1'),
  'retiring_since set, and a retiring till still counts as active');
select throws_ok(format($q$select public.retire_till(%L)$q$, :'t1'), 'P0001', 'till_not_active', 'retiring twice is refused');
select throws_ok(format($q$select public.cancel_till_retire(%L)$q$, :'t5'), 'P0001', 'till_not_retiring',
  'cancel on an active till is refused');
select lives_ok(format($q$select public.cancel_till_retire(%L)$q$, :'t1'), 'owner keeps the till');
select ok((select status = 'active' and retiring_since is null from public.tills where id = :'t1'), 'back to active');
select lives_ok(format($q$select public.retire_till(%L)$q$, :'t1'), 'retire again');
select tests.as_user(:'uad');
select lives_ok(format($q$select public.retire_till(%L)$q$, :'t2'), 'admin retires a till');
select tests.as_user(:'pa');
select lives_ok(format($q$select public.retire_till(%L)$q$, :'t3'), 'platform admin retires a till');
select lives_ok(format($q$select public.retire_till(%L)$q$, :'t4'), 'platform admin retires another');
select lives_ok(format($q$select public.retire_till(%L)$q$, :'t7'), 'and t7');

-- audit rows (readable by the platform admin)
select results_eq(
  format($q$select from_status || '>' || to_status || ':' || actor_kind from public.till_status_events
    where till_id = %L order by from_status, to_status$q$, :'t1'),
  array['active>retiring:member', 'active>retiring:member', 'retiring>active:member'],
  't1 audit: retire, keep, retire');
select is((select actor_kind from public.till_status_events where till_id = :'t3'), 'platform_admin',
  'platform admin actions are audited as platform_admin');
select ok((select actor_id = :'ua'::uuid from public.till_status_events where till_id = :'t1' and from_status = 'active' limit 1),
  'audit records the actor');

-- 4. Pairing codes and master data ---------------------------------------------------------------------------------
select tests.as_user(:'ua');
select lives_ok(format($q$select public.issue_till_pairing_code(%L)$q$, :'t1'), 'a retiring till can still be issued a pairing code');

-- Events arrive: t1 has 1..3 in the cloud, the hub reports head 7 and 2 unsent sales.
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is(tests.push(tests.chain(:'t1', 1, 3)), 'accepted,accepted,accepted', 'a retiring till''s events are accepted');
select is((select public.hub_report_tills(jsonb_build_array(
  jsonb_build_object('tillId', :'t1', 'hubContiguousSeq', 3, 'headSeq', 7, 'unsentSales', 2,
    'lastSeenAt', '2026-12-10T12:30:00.000+08:00')))), '{"saved":1,"ignored":0}'::jsonb, 'hub reports a till');

-- 5. Overview ----------------------------------------------------------------------------------------------------------
select tests.as_user(:'ua');
select results_eq(
  format($q$select status, cloud_contiguous_seq, hub_contiguous_seq, reported_head_seq, unsent_sales, sealed,
    waiting_records from public.till_sync_overview(%L) where till_id = %L$q$, :'sa1', :'t1'),
  $q$values ('retiring'::text, 3::bigint, 3::bigint, 7::bigint, 2, false, 4::bigint)$q$,
  'overview: waiting_records = max(head, hub) - cloud');
select is((select count(*)::int from public.till_sync_overview(:'sa1')), 7, 'overview lists the tills of the store only');
select results_eq(
  format($q$select waiting_records, last_seen_at is null from public.till_sync_overview(%L) where till_id = %L$q$,
    :'sa1', :'t5'),
  $q$values (0::bigint, true)$q$, 'a till never seen by the hub has no report and waits for nothing');
select tests.as_user(:'ub');
select is_empty(format($q$select * from public.till_sync_overview(%L)$q$, :'sa1'),
  'overview shows nothing of another business');
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is_empty(format($q$select * from public.till_sync_overview(%L)$q$, :'sa1'), 'a hub is not a back office member');
select tests.as_user(:'pa');
select is((select count(*)::int from public.till_sync_overview(:'sa1')), 7, 'platform admin reads any store');

-- 6. hub_report_tills ------------------------------------------------------------------------------------------------------
select tests.as_user(:'ua');
select throws_ok($q$select public.hub_report_tills('[]'::jsonb)$q$, '42501', 'not_a_hub', 'only a hub may report');
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is((select public.hub_report_tills(jsonb_build_array(
  jsonb_build_object('tillId', :'t8', 'hubContiguousSeq', 1, 'headSeq', 1, 'unsentSales', 0, 'lastSeenAt', null),
  jsonb_build_object('tillId', gen_random_uuid(), 'hubContiguousSeq', 1)))), '{"saved":0,"ignored":2}'::jsonb,
  'tills of another store and unknown tills are ignored');
select is((select public.hub_report_tills(jsonb_build_array(
  jsonb_build_object('tillId', :'t5', 'hubContiguousSeq', 0)))), '{"saved":1,"ignored":0}'::jsonb,
  'head, unsent sales and last seen may be omitted');
select throws_ok($q$select public.hub_report_tills('{"a":1}'::jsonb)$q$, 'P0001', 'invalid_report', 'a non-array is invalid');
select throws_ok(format($q$select public.hub_report_tills(jsonb_build_array(jsonb_build_object('tillId', %L,
  'hubContiguousSeq', -1)))$q$, :'t1'), 'P0001', 'invalid_report', 'a negative seq is invalid');
select throws_ok(format($q$select public.hub_report_tills(jsonb_build_array(jsonb_build_object('tillId', %L,
  'hubContiguousSeq', 1, 'lastSeenAt', 'yesterday')))$q$, :'t1'), 'P0001', 'invalid_report', 'a bad timestamp is invalid');
select throws_ok(
  $q$select public.hub_report_tills((select jsonb_agg('{}'::jsonb) from generate_series(1, 201)))$q$,
  'P0001', 'batch_too_large', 'more than 200 reports are refused');
select is((select count(*)::int from public.till_sync_reports), 0, 'a hub cannot read reports (not a member)');
select throws_ok(format($q$insert into public.till_sync_reports (till_id, business_id, store_id, hub_contiguous_seq)
  values (%L, %L, %L, 1)$q$, :'t6', :'a', :'sa1'), '42501', null, 'no direct inserts into till_sync_reports');
select tests.as_user(:'ua');
select is((select count(*)::int from public.till_sync_reports), 2, 'members read their reports');
select tests.as_user(:'ub');
select is((select count(*)::int from public.till_sync_reports), 0, 'another business reads none');

-- 7. Support override ------------------------------------------------------------------------------------------------------------
select tests.as_user(:'pa');
select throws_ok(format($q$select public.support_force_retire_till(%L, 'short')$q$, :'t1'), 'P0001', 'reason_required',
  'a short reason is refused');
select throws_ok(format($q$select public.support_force_retire_till(%L, '   too short   ')$q$, :'t1'), 'P0001',
  'reason_required', 'the reason is trimmed before the length check');
select throws_ok(format($q$select public.support_force_retire_till(%L, null)$q$, :'t1'), 'P0001', 'reason_required',
  'a missing reason is refused');
select throws_ok(format($q$select public.support_force_retire_till(%L, 'till stolen from the store')$q$, :'t5'),
  'P0001', 'till_not_retiring', 'only a retiring till can be force retired');
select throws_ok(format($q$select public.support_reopen_till(%L, 'till found in the back room')$q$, :'t1'),
  'P0001', 'till_not_retired', 'only a retired till can be reopened');
select lives_ok(format($q$select public.support_force_retire_till(%L, '  till stolen from the store  ')$q$, :'t1'),
  'platform admin force retires a retiring till');
select ok((select status = 'retired' and retired_by = 'override' and retired_at is not null and not active
    and retired_final_seq is null from public.tills where id = :'t1'), 't1 is retired by override');
select results_eq(
  format($q$select reason, actor_kind, cloud_contiguous_seq, reported_head_seq from public.till_status_events
    where till_id = %L and to_status = 'retired'$q$, :'t1'),
  $q$values ('till stolen from the store'::text, 'platform_admin'::text, 3::bigint, 7::bigint)$q$,
  'override audit holds the trimmed reason, the cloud seq and the last reported head');
select tests.as_user(:'ua');
select throws_ok(format($q$select public.issue_till_pairing_code(%L)$q$, :'t1'), 'P0001', 'till_inactive',
  'a retired till cannot be issued a pairing code');
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is(tests.push(tests.chain(:'t1', 4, 5)), 'accepted,accepted',
  'a till retired by override still delivers its events: no invoice is lost');
select results_eq(
  format($q$select t ->> 'status', (t ->> 'active')::boolean from jsonb_array_elements(
    public.hub_masterdata(0) -> 'tills') t where t ->> 'id' = %L$q$, :'t1'),
  $q$values ('retired'::text, false)$q$, 'hub_masterdata shows a retired till');
select results_eq(
  format($q$select t ->> 'status', (t ->> 'active')::boolean from jsonb_array_elements(
    public.hub_masterdata(0) -> 'tills') t where t ->> 'id' = %L$q$, :'t2'),
  $q$values ('retiring'::text, true)$q$, 'hub_masterdata shows a retiring till as active');
select tests.as_user(:'pa');
select throws_ok(format($q$select public.support_reopen_till(%L, 'short')$q$, :'t1'), 'P0001', 'reason_required',
  'reopen needs a reason');
select lives_ok(format($q$select public.support_reopen_till(%L, 'till found in the back room')$q$, :'t1'),
  'platform admin reopens an override');
select ok((select status = 'retiring' and retired_at is null and retired_by is null and active
    from public.tills where id = :'t1'), 'reopened till is retiring again');
select is((select count(*)::int from public.till_status_events where till_id = :'t1'), 5,
  'every transition of t1 was audited (5)');

-- 8. Automatic completion ------------------------------------------------------------------------------------------------------------
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
-- t2 (retiring): events 1..2 and its terminal event at seq 3
select is(tests.push(tests.chain(:'t2', 1, 3, 'till.retired')), 'accepted,accepted,accepted',
  'till.retired is an accepted event type');
select tests.as_owner();
select ok((select status = 'retired' and retired_by = 'till' and retired_final_seq = 3 and retired_at is not null
    from public.tills where id = :'t2'), 'a sealed, complete chain retires the till by itself');
select results_eq(
  format($q$select from_status, to_status, actor_kind, actor_id, cloud_contiguous_seq from public.till_status_events
    where till_id = %L and to_status = 'retired'$q$, :'t2'),
  $q$values ('retiring'::text, 'retired'::text, 'till'::text, null::uuid, 3::bigint)$q$, 'automatic retirement is audited');
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is(tests.push(tests.chain(:'t2', 4, 4)), 'rejected:till_retired', 'nothing may follow till.retired');
select is(tests.push(tests.chain(:'t2', 9, 9)), 'rejected:till_retired', 'not even with a gap');
select is((select count(*)::int from public.journal_events where till_id = :'t2'), 3, 't2 still has its 3 events');
select tests.as_user(:'ua');
select throws_ok(format($q$select public.cancel_till_retire(%L)$q$, :'t2'), 'P0001', 'till_sealed',
  'a sealed till cannot be kept');
select tests.as_user(:'pa');
select throws_ok(format($q$select public.support_reopen_till(%L, 'till found in the back room')$q$, :'t2'),
  'P0001', 'till_sealed', 'a till retired by its own event cannot be reopened');
select throws_ok(format($q$select public.support_force_retire_till(%L, 'till stolen from the store')$q$, :'t2'),
  'P0001', 'till_not_retiring', 'an already retired till cannot be force retired');

-- out of order: till.retired (seq 4) arrives before the gap (2, 3) is filled
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is(tests.push(tests.chain(:'t3', 1, 1)), 'accepted', 't3: seq 1');
select is(tests.push(tests.chain(:'t3', 4, 4, 'till.retired')), 'accepted', 't3: till.retired arrives early');
select tests.as_owner();
select is(tests.status_of(:'t3'), 'retiring', 'still retiring while the cloud has a gap');
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is(tests.push(tests.chain(:'t3', 2, 3)), 'accepted,accepted', 't3: the gap fills');
select tests.as_owner();
select ok((select status = 'retired' and retired_by = 'till' and retired_final_seq = 4
    from public.tills where id = :'t3'), 'the till retires when the gap fills');
select is(tests.audit_count(:'t3'), 2, 't3 has exactly two audit rows (retire, complete)');

-- a till.retired cannot be slotted in before events the cloud already holds
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is(tests.push(tests.chain(:'t4', 1, 1) || tests.chain(:'t4', 3, 3)), 'accepted,accepted', 't4: seq 1 and 3');
select is(tests.push(tests.chain(:'t4', 2, 2, 'till.retired')), 'rejected:till_retired',
  'till.retired below existing events is refused');
select tests.as_owner();
select is(tests.status_of(:'t4'), 'retiring', 't4 is not retired');

-- a batch: events after till.retired in the same batch are rejected, the rest is kept
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is(tests.push(tests.chain(:'t7', 1, 2, 'till.retired') || tests.chain(:'t7', 3, 3)),
  'accepted,accepted,rejected:till_retired', 'a batch ending past till.retired: the tail is rejected');
select is(tests.push(tests.chain(:'t7', 2, 2, 'till.retired', 'other')), 'conflict', 'same (till, seq) under another id stays a conflict');

-- an active till can seal too (the till was kept, but its chain is closed)
select is(tests.push(tests.chain(:'t6', 1, 2, 'till.retired')), 'accepted,accepted', 't6 (active) seals');
select tests.as_owner();
select results_eq(
  format($q$select status, retired_by, retired_final_seq from public.tills where id = %L$q$, :'t6'),
  $q$values ('retired'::text, 'till'::text, 2::bigint)$q$, 'a sealed chain retires even an active till');
select is((select from_status from public.till_status_events where till_id = :'t6'), 'active', 'audited from active');
select tests.as_user(:'ua');
select throws_ok(format($q$select public.cancel_till_retire(%L)$q$, :'t6'), 'P0001', 'till_sealed', 'it cannot be kept either');

-- 9. Audit rows are immutable and scoped ----------------------------------------------------------------------------------
select tests.as_owner();
select throws_ok($q$update public.till_status_events set reason = 'tampered'$q$, 'P0001', 'till_status_events_append_only',
  'audit rows cannot be updated, even by the owner');
select throws_ok($q$delete from public.till_status_events$q$, 'P0001', 'till_status_events_append_only',
  'audit rows cannot be deleted, even by the owner');
select throws_ok($q$truncate public.till_status_events$q$, 'P0001', 'till_status_events_append_only',
  'audit rows cannot be truncated, even by the owner');
select tests.as_user(:'ua');
select throws_ok(format($q$insert into public.till_status_events (till_id, business_id, store_id, from_status,
  to_status, actor_kind) values (%L, %L, %L, 'active', 'retiring', 'member')$q$, :'t5', :'a', :'sa1'),
  '42501', null, 'members cannot write audit rows');
select ok((select count(*) > 0 from public.till_status_events), 'members read the audit of their business');
select tests.as_user(:'ub');
select is((select count(*)::int from public.till_status_events), 0, 'another business reads no audit rows');
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is((select count(*)::int from public.till_status_events), 0, 'a hub reads no audit rows');
select tests.as_user(:'pa');
select ok((select count(*) > 0 from public.till_status_events), 'platform admin reads the audit');

select * from finish();
rollback;
