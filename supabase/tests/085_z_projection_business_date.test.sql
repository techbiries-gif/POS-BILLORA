begin;
select plan(9);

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


select gen_random_uuid() as a \gset
select gen_random_uuid() as sa \gset
select gen_random_uuid() as t1 \gset
select gen_random_uuid() as t2 \gset

insert into public.businesses (id, registered_name, tin, registered_address, vat_registered)
  values (:'a', 'Biz A', '123456789', 'Addr A', true);
insert into public.stores (id, business_id, name, address, branch_code) values (:'sa', :'a', 'A1', 'x', '00001');
insert into public.tills (id, business_id, store_id, name, min, machine_serial_no, ptu_no) values
  (:'t1', :'a', :'sa', 'T1', 'MIN1', 'SN1', 'PTU1'), (:'t2', :'a', :'sa', 'T2', 'MIN2', 'SN2', 'PTU2');

-- The reading's own business date (payload.reading.businessDate, the day the Z closes) keys the row,
-- not the event envelope's business date (the day the Z was run).

-- 1. Z for 2026-12-05 run the next morning: envelope date 2026-12-06, reading date 2026-12-05.
select tests.jins(:'t1', :'a', :'sa', 1, 'reading.z', '2026-12-06', false,
  tests.zpayload(:'t1', '2026-12-05', 1, 0, 0, 1000, 1000)) as e1 \gset
select is((select business_date::text from public.z_readings where event_id = :'e1'), '2026-12-05',
  'Z run the next morning is keyed on the reading business date');

-- 2. The Z for 2026-12-06 later that same calendar day is not dropped.
select tests.jins(:'t1', :'a', :'sa', 2, 'reading.z', '2026-12-06', false,
  tests.zpayload(:'t1', '2026-12-06', 2, 0, 1000, 3000, 2000)) as e2 \gset
select is((select count(*)::int from public.z_readings where till_id = :'t1'), 2, 'both Zs are projected');
select is((select business_date::text from public.z_readings where event_id = :'e2'), '2026-12-06',
  'the second Z keeps its own reading date');
select ok((select bool_and(continuity_ok) from public.z_readings where till_id = :'t1'), 'both are continuous');

-- 3. Repair: build the old (broken) state on till 2, then repair.
select ok(to_regprocedure('app.repair_z_readings()') is not null, 'repair function exists');
alter table public.journal_events disable trigger journal_events_project_z;
select tests.jins(:'t2', :'a', :'sa', 1, 'reading.z', '2026-12-06', false,
  tests.zpayload(:'t2', '2026-12-05', 1, 0, 0, 1000, 1000)) as r1 \gset
select tests.jins(:'t2', :'a', :'sa', 2, 'reading.z', '2026-12-06', false,
  tests.zpayload(:'t2', '2026-12-06', 2, 0, 1000, 3000, 2000)) as r2 \gset
alter table public.journal_events enable trigger journal_events_project_z;
-- the old projection: envelope date as the key, the second Z dropped by on conflict do nothing
insert into public.z_readings (event_id, business_id, store_id, till_id, business_date, z_counter,
  gt_reset_counter, first_invoice, last_invoice, gross_sales, sc_pwd_vat_removed, sc_discount, pwd_discount,
  service_charge, service_charge_vat, void_amount, refund_amount, net_sales, vatable_sales, vat_amount,
  vat_exempt_sales, zero_rated_sales, old_grand_total, new_grand_total, continuity_ok)
values (:'r1', :'a', :'sa', :'t2', '2026-12-06', 1, 0, 'INV-0000000001', 'INV-0000000009', 1000, 11, 12, 13,
  16, 17, 14, 15, 900, 0, 18, 19, 20, 0, 1000, true);
select is((select count(*)::int from public.z_readings where till_id = :'t2'), 1, 'old state: one mis-keyed row, one dropped Z');

select app.repair_z_readings();
select results_eq(format($q$select business_date::text, z_counter, continuity_ok from public.z_readings
  where till_id = %L order by z_counter$q$, :'t2'),
  $q$values ('2026-12-05', 1, true), ('2026-12-06', 2, true)$q$, 'repair re-keys the old row and projects the dropped Z');
select app.repair_z_readings();
select is((select count(*)::int from public.z_readings where till_id = :'t2'), 2, 'repair is idempotent');
select is((select count(*)::int from public.z_readings where till_id = :'t1'), 2, 'repair leaves a correct till alone');

select * from finish();
rollback;
