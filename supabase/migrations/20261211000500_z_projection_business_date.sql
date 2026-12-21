-- Z projection keys on the reading's own business date (payload.reading.businessDate, the day the Z
-- closes), not the event envelope's business date (the day the Z was run). A Z for day D run the next
-- morning carries envelope date D+1; the later Z for D+1 then hit unique (till_id, business_date) and was
-- silently dropped by on conflict do nothing.
--
-- Other projections checked: daily_sales groups z_readings by its business_date (now the reading's date,
-- correct) and counts training events by the envelope date (correct: training activity belongs to the
-- day it happened). journal_gaps keys on seq only. No other trigger or view reads journal_events.business_date.

-- The projection body, callable from the trigger and from the repair below.
create function app.project_z_from_event(e public.journal_events) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r jsonb := e.payload -> 'reading';
  t jsonb := e.payload -> 'reading' -> 'totals';
  v_z int;
  v_reset int;
  v_old bigint;
  v_new bigint;
  v_gross bigint;
  v_date date;
  v_prev_new bigint;
  v_prev_reset int;
  v_found boolean;
  v_ok boolean;
begin
  begin
    v_z := (r ->> 'zCounter')::int;
    v_reset := (r ->> 'gtResetCounter')::int;
    v_old := (r ->> 'oldGrandTotal')::bigint;
    v_new := (r ->> 'newGrandTotal')::bigint;
    v_gross := (t ->> 'grossSales')::bigint;
    v_date := (r ->> 'businessDate')::date;

    select p.new_grand_total, p.gt_reset_counter into v_prev_new, v_prev_reset
    from public.z_readings p
    where p.till_id = e.till_id
      and (p.gt_reset_counter, p.z_counter) < (v_reset, v_z)
    order by p.gt_reset_counter desc, p.z_counter desc
    limit 1;
    v_found := found;

    v_ok := (v_new = v_old + v_gross)
      and (not v_found or v_reset > v_prev_reset or v_old = v_prev_new);

    insert into public.z_readings (event_id, business_id, store_id, till_id, business_date, z_counter,
      gt_reset_counter, first_invoice, last_invoice, gross_sales, sc_pwd_vat_removed, sc_discount,
      pwd_discount, service_charge, service_charge_vat, void_amount, refund_amount, net_sales,
      vatable_sales, vat_amount, vat_exempt_sales, zero_rated_sales, old_grand_total, new_grand_total,
      continuity_ok)
    values (e.event_id, e.business_id, e.store_id, e.till_id, v_date, v_z, v_reset,
      t ->> 'firstInvoice', t ->> 'lastInvoice', v_gross,
      (t ->> 'scPwdVatRemoved')::bigint, (t ->> 'scDiscount')::bigint, (t ->> 'pwdDiscount')::bigint,
      (t ->> 'serviceCharge')::bigint, (t ->> 'serviceChargeVat')::bigint, (t ->> 'voidAmount')::bigint,
      (t ->> 'refundAmount')::bigint, (t ->> 'netSales')::bigint, (t ->> 'vatableSales')::bigint,
      (t ->> 'vatAmount')::bigint, (t ->> 'vatExemptSales')::bigint, (t ->> 'zeroRatedSales')::bigint,
      v_old, v_new, coalesce(v_ok, false))
    on conflict do nothing;
  exception
    when invalid_text_representation or null_value_not_allowed or numeric_value_out_of_range
      or invalid_parameter_value or datatype_mismatch or not_null_violation
      or invalid_datetime_format or datetime_field_overflow then
      null;
  end;
end
$$;
revoke execute on function app.project_z_from_event(public.journal_events) from public, anon, authenticated;

create or replace function app.project_z_reading() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.project_z_from_event(new);
  return null;
end
$$;

create function app.safe_date(p text) returns date
language plpgsql immutable set search_path = ''
as $$
begin
  return p::date;
exception when others then
  return null;
end
$$;
revoke execute on function app.safe_date(text) from public, anon, authenticated;

-- Rebuilds the Z history of every till whose rows are mis-keyed (key differs from the reading's own date)
-- or that has a stored non-training reading.z without a row, by re-projecting that till's events in seq
-- order (so continuity_ok is computed as the trigger does). z_readings is derived data; the journal is
-- untouched. Idempotent: a second run finds nothing mis-keyed and re-derives the same rows.
create function app.repair_z_readings() returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_tills uuid[];
  e public.journal_events;
begin
  select coalesce(array_agg(distinct x.till_id), '{}') into v_tills from (
    select z.till_id from public.z_readings z
      join public.journal_events j on j.event_id = z.event_id
      where z.business_date is distinct from (app.safe_date(j.payload -> 'reading' ->> 'businessDate'))
    union
    select j.till_id from public.journal_events j
      where j.type = 'reading.z' and not j.training
        and not exists (select 1 from public.z_readings z where z.event_id = j.event_id)
  ) x;
  if cardinality(v_tills) = 0 then
    return;
  end if;

  alter table public.z_readings disable trigger z_readings_no_update_delete;
  delete from public.z_readings where till_id = any (v_tills);
  alter table public.z_readings enable trigger z_readings_no_update_delete;

  for e in
    select * from public.journal_events j
    where j.till_id = any (v_tills) and j.type = 'reading.z' and not j.training
    order by j.till_id, j.seq
  loop
    perform app.project_z_from_event(e);
  end loop;
end
$$;
revoke execute on function app.repair_z_readings() from public, anon, authenticated;

select app.repair_z_readings();
