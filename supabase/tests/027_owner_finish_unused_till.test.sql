-- Round 9: an owner finishes retiring a till that never sent a record and was never paired.
begin;
select plan(38);

select tests.create_user('ua@x') as ua \gset
select tests.create_user('uad@x') as uad \gset
select tests.create_user('ub@x') as ub \gset
select tests.create_user('pa@x') as pa \gset
select tests.create_user('hu1@x') as hu1 \gset
select gen_random_uuid() as a \gset
select gen_random_uuid() as b \gset
select gen_random_uuid() as sa1 \gset
select gen_random_uuid() as sb1 \gset
select gen_random_uuid() as hub1 \gset
select gen_random_uuid() as t1 \gset
select gen_random_uuid() as t2 \gset
select gen_random_uuid() as t3 \gset
select gen_random_uuid() as t4 \gset
select gen_random_uuid() as t5 \gset
select gen_random_uuid() as t6 \gset
select gen_random_uuid() as t7 \gset
select gen_random_uuid() as t8 \gset

insert into public.businesses (id, registered_name, tin, registered_address, vat_registered) values
  (:'a', 'Biz A', '123456789', 'Addr A', true), (:'b', 'Biz B', '987654321', 'Addr B', false);
insert into public.memberships (business_id, user_id, role) values
  (:'a', :'ua', 'owner'), (:'a', :'uad', 'admin'), (:'b', :'ub', 'owner');
insert into public.platform_admins (user_id) values (:'pa');
insert into public.platform_settings (supplier_name, supplier_address, supplier_tin, accreditation_no,
  accreditation_issued_on) values ('Supplier', 'Addr', '333333333', 'ACC-1', '2026-01-01')
  on conflict (id) do nothing;
insert into public.stores (id, business_id, name, address, branch_code) values
  (:'sa1', :'a', 'A1', 'x', '00001'), (:'sb1', :'b', 'B1', 'x', '00001');
insert into public.tills (id, business_id, store_id, name, min, machine_serial_no, ptu_no) values
  (:'t1', :'a', :'sa1', 'T1', 'MIN-1', 'SN1', 'PTU1'),
  (:'t2', :'a', :'sa1', 'T2', 'MIN-2', 'SN2', 'PTU2'),
  (:'t3', :'a', :'sa1', 'T3', 'MIN-3', 'SN3', 'PTU3'),
  (:'t4', :'a', :'sa1', 'T4', 'MIN-4', 'SN4', 'PTU4'),
  (:'t5', :'a', :'sa1', 'T5', 'MIN-5', 'SN5', 'PTU5'),
  (:'t6', :'a', :'sa1', 'T6', 'MIN-6', 'SN6', 'PTU6'),
  (:'t7', :'a', :'sa1', 'T7', 'MIN-7', 'SN7', 'PTU7'),
  (:'t8', :'a', :'sa1', 'T8', 'MIN-8', 'SN8', 'PTU8');

create temp table tl (till uuid primary key, biz uuid not null, store uuid not null);
insert into tl select id, business_id, store_id from public.tills;
grant all on tl to public;
-- Event builders. The cloud recomputes every hash, so these build events with REAL hashes
-- (app.event_hash, checked against core in 075_event_hash.test.sql). Event ids and hashes are deterministic
-- per (till, seq, type), so a later call that starts after a gap points back at exactly the hash the earlier
-- call's event has; p_salt gives the same (till, seq) another event id.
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
create function tests.status_of(p_till uuid) returns text language sql as $$
  select status from public.tills where id = p_till
$$;
create function tests.audit_count(p_till uuid) returns int language sql as $$
  select count(*)::int from public.till_status_events where till_id = p_till
$$;
create function tests.finishable(p_till uuid) returns boolean language sql as $$
  select can_finish_unused from public.till_sync_overview((select store from tl where till = p_till))
  where till_id = p_till
$$;

-- Put t1..t8 (except t2, kept active) into 'retiring' as the owner.
select tests.as_user(:'ua');
select public.retire_till(id) from public.tills where id in (:'t1', :'t3', :'t4', :'t5', :'t6', :'t7', :'t8');

-- 1. Who may call it ------------------------------------------------------------------------------------------------
select tests.as_anon();
select throws_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, :'t1'), '42501', null, 'anon is refused');
select tests.as_user(:'ub');
select throws_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, :'t1'), '42501', 'not_authorized',
  'the owner of another business is refused');
select tests.as_user(:'uad');
select throws_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, :'t1'), '42501', 'not_authorized',
  'an admin who is not the owner is refused');
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select throws_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, :'t1'), '42501', 'not_authorized',
  'a hub is refused');
select tests.as_user(:'pa');
select throws_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, :'t1'), '42501', 'not_authorized',
  'a platform admin who is not the owner is refused (support has its own override)');
select tests.as_owner();
select is(tests.status_of(:'t1'), 'retiring', 'every refusal left the till retiring');

-- 2. Wrong state ---------------------------------------------------------------------------------------------------
select tests.as_user(:'ua');
select throws_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, gen_random_uuid()), 'P0002',
  'till_not_found', 'unknown till');
select throws_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, :'t2'), 'P0001',
  'till_not_retiring', 'an active till is refused');

-- 3. Records exist ---------------------------------------------------------------------------------------------------
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is(tests.push(tests.chain(:'t3', 1, 2)), 'accepted,accepted', 't3 sends two records');
select tests.as_user(:'ua');
select is(tests.finishable(:'t3'), false, 'the overview does not offer finish for a till with records');
select throws_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, :'t3'), 'P0001',
  'till_has_records', 'a till with records in the cloud is refused');

-- the hub reports records the cloud does not hold yet
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select public.hub_report_tills(jsonb_build_array(jsonb_build_object('tillId', :'t4', 'hubContiguousSeq', 3,
  'headSeq', 5, 'unsentSales', 1, 'lastSeenAt', '2026-12-10T10:00:00Z')));
select tests.as_user(:'ua');
select throws_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, :'t4'), 'P0001',
  'till_has_records', 'a till whose hub reports records not yet in the cloud is refused');

-- 4. Ever paired ------------------------------------------------------------------------------------------------------
select is(tests.finishable(:'t5'), true, 'a till with no code ever issued can be finished');
select ok(public.issue_till_pairing_code(:'t5') ~ '^[0-9A-Z]{5}-[0-9A-Z]{5}$', 'a pairing code is issued for t5');
select is(tests.finishable(:'t5'), false, 'the overview stops offering finish once a code was issued');
select throws_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, :'t5'), 'P0001',
  'till_was_paired', 'a till that was ever issued a pairing code is refused');
select tests.as_owner();
select ok((select pairing_code_first_issued_at is not null from public.tills where id = :'t5'),
  'issuing a code sets the permanent marker');
-- even if the code row disappears (re-issue replaces it, support could clear it), the marker remains
delete from public.till_pairing_codes where till_id = :'t5';
select tests.as_user(:'ua');
select throws_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, :'t5'), 'P0001',
  'till_was_paired', 'the marker still refuses after the code row is gone');
select throws_ok(format($q$update public.tills set pairing_code_first_issued_at = null where id = %L$q$, :'t5'),
  '42501', null, 'the owner cannot clear the marker');
select throws_ok(format($q$delete from public.till_pairing_codes where till_id = %L$q$, :'t5'), '42501', null,
  'the owner cannot delete pairing code rows');

-- the hub saw the till (a pairing happened) but it reports no records: still refused
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select public.hub_report_tills(jsonb_build_array(jsonb_build_object('tillId', :'t6', 'hubContiguousSeq', 0,
  'headSeq', 0, 'unsentSales', 0, 'lastSeenAt', '2026-12-10T10:00:00Z')));
select tests.as_user(:'ua');
select throws_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, :'t6'), 'P0001',
  'till_was_paired', 'a till the hub has seen is refused even with nothing to send');

-- 5. The happy path --------------------------------------------------------------------------------------------------
select is(tests.finishable(:'t7'), true, 'an unused retiring till is offered "Finish retiring"');
select is(tests.audit_count(:'t7'), 1, 'one audit row so far (active -> retiring)');
select lives_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, :'t7'), 'the owner finishes it');
select ok((select status = 'retired' and retired_by = 'owner' and retired_at is not null and not active
    and retired_final_seq is null and retiring_since is not null from public.tills where id = :'t7'),
  't7 is retired by the owner');
select is(tests.audit_count(:'t7'), 2, 'one more audit row');
select results_eq(
  format($q$select from_status, to_status, actor_kind, actor_id, reason, cloud_contiguous_seq, reported_head_seq
    from public.till_status_events where till_id = %L and to_status = 'retired'$q$, :'t7'),
  format($q$values ('retiring'::text, 'retired'::text, 'member'::text, %L::uuid,
    'owner finished retiring: till never paired, no records'::text, 0::bigint, null::int)$q$, :'ua'),
  'the audit row names the owner, the reason and the cloud position');
select is(tests.finishable(:'t7'), false, 'a retired till is no longer offered finish');
select throws_ok(format($q$select public.owner_finish_unused_till_retire(%L)$q$, :'t7'), 'P0001', 'till_not_retiring',
  'finishing twice is refused');
select throws_ok(format($q$select public.issue_till_pairing_code(%L)$q$, :'t7'), 'P0001', 'till_inactive',
  'a pairing code cannot be issued for the finished till');
select throws_ok(format($q$select public.cancel_till_retire(%L)$q$, :'t7'), 'P0001', 'till_not_retiring',
  'it cannot be kept either');
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is(tests.push(tests.chain(:'t7', 1, 1)), 'accepted', 'the cloud still accepts a record a retired till sends (nothing is lost)');
select tests.as_user(:'pa');
select lives_ok(format($q$select public.support_reopen_till(%L, 'owner finished it by mistake')$q$, :'t7'),
  'support can reopen an owner-retired till');

-- 6. Locking: issuing a code and finishing run on the same till row (finish takes FOR UPDATE) -------------------------
select tests.as_owner();
select ok((select prosrc like '%for update%' from pg_proc where proname = 'owner_finish_unused_till_retire'),
  'finish locks the till row');
select ok((select prosrc like '%for update%' from pg_proc where proname = 'store_till_pairing_code'),
  'issuing a pairing code locks the till row');

-- 7. An earlier code, issued but never used, cannot pair a retired till --------------------------------------------------
select tests.as_user(:'ua');
select public.issue_till_pairing_code(:'t8');
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is((select count(*)::int from jsonb_array_elements(public.hub_masterdata(0) -> 'tillPairing') e
    where e ->> 'tillId' = :'t8'), 1, 'the hub gets the code of a retiring till');
select tests.as_user(:'pa');
select public.support_force_retire_till(:'t8', 'till lost before it was ever used');
select tests.as_owner();
select is((select count(*)::int from public.till_pairing_codes where till_id = :'t8'), 0,
  'retiring for good drops the till''s pairing code');
select tests.as_hub(:'hu1', :'hub1', :'sa1', :'a');
select is((select count(*)::int from jsonb_array_elements(public.hub_masterdata(0) -> 'tillPairing') e
    where e ->> 'tillId' = :'t8'), 0, 'the hub no longer receives a code for the retired till');

select * from finish();
rollback;
