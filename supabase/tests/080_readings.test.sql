begin;
select plan(22);

-- A core ZReading payload ({reading: ...}); money in centavos.
create function tests.zpayload(p_till uuid, p_date text, p_z int, p_reset int, p_old bigint, p_new bigint,
  p_gross bigint, p_vatable bigint default 0) returns jsonb language sql as $$
  select jsonb_build_object('reading', jsonb_build_object(
    'tillId', p_till, 'businessDate', p_date, 'from', p_date || 'T06:00:00.000+08:00',
    'to', p_date || 'T22:00:00.000+08:00', 'zCounter', p_z, 'gtResetCounter', p_reset,
    'oldGrandTotal', p_old, 'newGrandTotal', p_new,
    'totals', jsonb_build_object(
      'grossSales', p_gross, 'scPwdVatRemoved', 11, 'scDiscount', 12, 'pwdDiscount', 13,
      'voidAmount', 14, 'refundAmount', 15, 'serviceCharge', 16, 'serviceChargeVat', 17,
      'netSales', p_gross - 100, 'vatableSales', p_vatable, 'vatAmount', 18, 'vatExemptSales', 19,
      'zeroRatedSales', 20, 'byTender', '[]'::jsonb, 'bySalesCategory', '[]'::jsonb,
      'counts', jsonb_build_object('invoices', 1, 'voidedInvoices', 0, 'lineVoids', 0, 'refunds', 0,
        'reprints', 0, 'drawerOpens', 0, 'diners', 0, 'scTxns', 0, 'pwdTxns', 0, 'trainingEvents', 0),
      'firstInvoice', 'INV-0000000001', 'lastInvoice', 'INV-0000000009')))
$$;

create function tests.jins(p_till uuid, p_biz uuid, p_store uuid, p_seq int, p_type text, p_date text,
  p_training boolean, p_payload jsonb) returns uuid language plpgsql as $$
declare v uuid := gen_random_uuid();
begin
  insert into public.journal_events (event_id, business_id, store_id, till_id, seq, type, schema_version,
    occurred_at, occurred_at_raw, business_date, actor_id, training, payload, prev_hash, hash)
  values (v, p_biz, p_store, p_till, p_seq, p_type, 1, '2026-12-05T12:00:00+08:00',
    '2026-12-05T12:00:00.000+08:00', p_date::date, gen_random_uuid(), p_training, p_payload,
    repeat('0', 64), repeat('a', 64));
  return v;
end $$;

select tests.create_user('ua@x') as ua \gset
select tests.create_user('ub@x') as ub \gset
select gen_random_uuid() as a \gset
select gen_random_uuid() as b \gset
select gen_random_uuid() as sa \gset
select gen_random_uuid() as sb \gset
select gen_random_uuid() as t1 \gset
select gen_random_uuid() as t2 \gset
select gen_random_uuid() as tb \gset

insert into public.businesses (id, registered_name, tin, registered_address, vat_registered) values
  (:'a', 'Biz A', '123456789', 'Addr A', true), (:'b', 'Biz B', '987654321', 'Addr B', false);
insert into public.memberships (business_id, user_id, role) values (:'a', :'ua', 'owner'), (:'b', :'ub', 'owner');
insert into public.stores (id, business_id, name, address, branch_code) values
  (:'sa', :'a', 'A1', 'x', '00001'), (:'sb', :'b', 'B1', 'x', '00001');
insert into public.tills (id, business_id, store_id, name, min, machine_serial_no, ptu_no) values
  (:'t1', :'a', :'sa', 'T1', 'MIN1', 'SN1', 'PTU1'),
  (:'t2', :'a', :'sa', 'T2', 'MIN2', 'SN2', 'PTU2'),
  (:'tb', :'b', :'sb', 'TB', 'MINB', 'SNB', 'PTUB');

select has_table('public', 'z_readings', 'z_readings exists');

-- 1. A reading.z creates one row with matching sums and both counters.
select tests.jins(:'t1', :'a', :'sa', 1, 'reading.z', '2026-12-05', false,
  tests.zpayload(:'t1', '2026-12-05', 5, 0, 0, 100000, 100000, 80000)) as z1 \gset
select is((select count(*)::int from public.z_readings), 1, 'one z_readings row');
select results_eq(format($q$select z_counter, gt_reset_counter, gross_sales, sc_pwd_vat_removed, sc_discount,
    pwd_discount, service_charge, service_charge_vat, void_amount, refund_amount, net_sales, vatable_sales,
    vat_amount, vat_exempt_sales, zero_rated_sales, old_grand_total, new_grand_total, first_invoice,
    last_invoice, business_date::text, continuity_ok
  from public.z_readings where event_id = %L$q$, :'z1'),
  $q$values (5, 0, 100000::bigint, 11::bigint, 12::bigint, 13::bigint, 16::bigint, 17::bigint, 14::bigint,
    15::bigint, 99900::bigint, 80000::bigint, 18::bigint, 19::bigint, 20::bigint, 0::bigint, 100000::bigint,
    'INV-0000000001', 'INV-0000000009', '2026-12-05', true)$q$, 'columns map from the core ZReading');

-- 2. Training reading.z creates none.
select tests.jins(:'t1', :'a', :'sa', 2, 'reading.z', '2026-12-05', true,
  tests.zpayload(:'t1', '2026-12-05', 6, 0, 100000, 150000, 50000));
select is((select count(*)::int from public.z_readings), 1, 'training reading.z creates no row');

-- 3. GT discontinuity: stored with continuity_ok = false, event kept.
select tests.jins(:'t1', :'a', :'sa', 3, 'reading.z', '2026-12-06', false,
  tests.zpayload(:'t1', '2026-12-06', 6, 0, 90000, 140000, 50000)) as z3 \gset
select is((select continuity_ok from public.z_readings where event_id = :'z3'), false, 'GT discontinuity flagged');
select is((select count(*)::int from public.journal_events where event_id = :'z3'), 1, 'discontinuity event kept');

-- 3b. GT arithmetic off (new <> old + gross) flagged too.
select tests.jins(:'t1', :'a', :'sa', 4, 'reading.z', '2026-12-07', false,
  tests.zpayload(:'t1', '2026-12-07', 7, 0, 140000, 150000, 50000)) as z4 \gset
select is((select continuity_ok from public.z_readings where event_id = :'z4'), false, 'new <> old + gross flagged');

-- 4. Higher gt_reset_counter with GT restarting at 0 is ok.
select tests.jins(:'t1', :'a', :'sa', 5, 'reading.z', '2026-12-08', false,
  tests.zpayload(:'t1', '2026-12-08', 1, 1, 0, 20000, 20000)) as z5 \gset
select is((select continuity_ok from public.z_readings where event_id = :'z5'), true, 'GT reset is continuous');

-- 4b. Proper continuation after a good row.
select tests.jins(:'t1', :'a', :'sa', 6, 'reading.z', '2026-12-09', false,
  tests.zpayload(:'t1', '2026-12-09', 2, 1, 20000, 50000, 30000)) as z6 \gset
select is((select continuity_ok from public.z_readings where event_id = :'z6'), true, 'chained Z is continuous');

-- Duplicates / malformed payloads never fail the journal insert.
select lives_ok(format($q$select tests.jins(%L, %L, %L, 7, 'reading.z', '2026-12-09', false,
  tests.zpayload(%L, '2026-12-09', 3, 1, 50000, 60000, 10000))$q$, :'t1', :'a', :'sa', :'t1'),
  'second Z for the same till/day does not fail the journal insert');
select is((select count(*)::int from public.z_readings where till_id = :'t1' and business_date = '2026-12-09'), 1,
  'only the first Z of the day is projected');
select lives_ok(format($q$select tests.jins(%L, %L, %L, 8, 'reading.z', '2026-12-10', false,
  '{"reading":{"zCounter":"abc"}}'::jsonb)$q$, :'t1', :'a', :'sa'), 'malformed payload does not fail the journal insert');
select lives_ok(format($q$select tests.jins(%L, %L, %L, 9, 'reading.z', '2026-12-10', false, '{}'::jsonb)$q$,
  :'t1', :'a', :'sa'), 'missing reading does not fail the journal insert');
select is((select count(*)::int from public.z_readings where business_date = '2026-12-10'), 0, 'no row for bad payloads');

-- Append-only.
select throws_ok(format($q$update public.z_readings set gross_sales = 1 where event_id = %L$q$, :'z1'),
  'P0001', 'journal_append_only', 'z_readings update blocked');
select throws_ok(format($q$delete from public.z_readings where event_id = %L$q$, :'z1'),
  'P0001', 'journal_append_only', 'z_readings delete blocked');

-- daily_sales: two tills in store A on 2026-12-11 plus a training event; training-only date.
select tests.jins(:'t1', :'a', :'sa', 10, 'reading.z', '2026-12-11', false,
  tests.zpayload(:'t1', '2026-12-11', 8, 1, 50000, 60000, 10000, 1000));
select tests.jins(:'t2', :'a', :'sa', 1, 'reading.z', '2026-12-11', false,
  tests.zpayload(:'t2', '2026-12-11', 1, 0, 0, 5000, 5000, 400));
select tests.jins(:'t2', :'a', :'sa', 2, 'sale.completed', '2026-12-11', true, '{}'::jsonb);
select tests.jins(:'t2', :'a', :'sa', 3, 'sale.completed', '2026-12-20', true, '{}'::jsonb);
select tests.jins(:'tb', :'b', :'sb', 1, 'reading.z', '2026-12-11', false,
  tests.zpayload(:'tb', '2026-12-11', 1, 0, 0, 7000, 7000));

select tests.as_user(:'ua');
select results_eq($q$select gross_sales, vatable_sales, vat_amount, till_count::int, z_count::int,
    continuity_warnings::int, training_event_count::int
  from public.daily_sales where store_id = (select id from public.stores where name = 'A1')
    and business_date = '2026-12-11'$q$,
  $q$values (15000::bigint, 1400::bigint, 36::bigint, 2, 2, 0, 1)$q$, 'daily_sales sums both tills, excludes training');
select results_eq($q$select gross_sales, z_count::int, training_event_count::int from public.daily_sales
  where business_date = '2026-12-20'$q$, $q$values (0::bigint, 0, 1)$q$, 'training-only date still appears with zero money');
select is((select continuity_warnings::int from public.daily_sales where business_date = '2026-12-06'), 1,
  'continuity warning counted');
select is((select count(*)::int from public.daily_sales where business_id = :'b'), 0, 'user A sees no B daily_sales');

-- journal_gaps: t2 has seqs 1, 2, 3, then 6.
select tests.as_owner();
select tests.jins(:'t2', :'a', :'sa', 6, 'shift.opened', '2026-12-11', false, '{}'::jsonb);
select tests.as_user(:'ua');
select results_eq(format($q$select gap_from, gap_to from public.journal_gaps where till_id = %L$q$, :'t2'),
  $q$values (4::bigint, 5::bigint)$q$, 'journal_gaps reports 4..5 for seqs 1,2,3,6');

select tests.as_user(:'ub');
select is((select count(*)::int from public.z_readings where business_id = :'a')
  + (select count(*)::int from public.daily_sales where business_id = :'a')
  + (select count(*)::int from public.journal_gaps where business_id = :'a'), 0,
  'user B sees no rows of A in z_readings, daily_sales, journal_gaps');

select * from finish();
rollback;
