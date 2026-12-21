-- Z-reading projection (core ZReading), daily_sales view and journal_gaps view.

create table public.z_readings (
  -- The FK also makes TRUNCATE journal_events fail (0A000) before its append-only trigger runs;
  -- either way the journal can't be truncated.
  event_id uuid primary key references public.journal_events (event_id) on delete restrict,
  business_id uuid not null references public.businesses (id) on delete restrict,
  store_id uuid not null references public.stores (id) on delete restrict,
  till_id uuid not null references public.tills (id) on delete restrict,
  business_date date not null,
  z_counter int not null,
  gt_reset_counter int not null,
  first_invoice text,
  last_invoice text,
  gross_sales bigint not null,
  sc_pwd_vat_removed bigint not null,
  sc_discount bigint not null,
  pwd_discount bigint not null,
  service_charge bigint not null,
  service_charge_vat bigint not null,
  void_amount bigint not null,
  refund_amount bigint not null,
  net_sales bigint not null,
  vatable_sales bigint not null,
  vat_amount bigint not null,
  vat_exempt_sales bigint not null,
  zero_rated_sales bigint not null,
  old_grand_total bigint not null,
  new_grand_total bigint not null,
  -- false when old GT <> the previous Z's new GT (without a higher gt_reset_counter) or when
  -- new GT <> old GT + gross sales. A warning only: the journal event is never rejected.
  continuity_ok boolean not null,
  unique (till_id, gt_reset_counter, z_counter),
  unique (till_id, business_date)
);
create index z_readings_business_id_idx on public.z_readings (business_id);
create index z_readings_store_date_idx on public.z_readings (store_id, business_date);
create index z_readings_till_id_idx on public.z_readings (till_id);

create trigger z_readings_no_update_delete before update or delete on public.z_readings
  for each row execute function app.journal_append_only();
create trigger z_readings_no_truncate before truncate on public.z_readings
  for each statement execute function app.journal_append_only();

alter table public.z_readings enable row level security;
revoke all on public.z_readings from public, anon;
revoke insert, update, delete, truncate on public.z_readings from public, anon, authenticated, service_role;
grant select on public.z_readings to authenticated, service_role;

create policy z_readings_select_member on public.z_readings for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));
create policy z_readings_select_hub on public.z_readings for select to authenticated
  using (store_id = (select app.hub_store_id()));

-- Projection of a non-training reading.z. A second Z for the same till/day or a repeated counter
-- hits on conflict do nothing (the journal keeps the event; the Z history shows only the first).
-- Missing or malformed payload fields skip the projection; the journal insert never fails.
create function app.project_z_reading() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r jsonb := new.payload -> 'reading';
  t jsonb := new.payload -> 'reading' -> 'totals';
  v_z int;
  v_reset int;
  v_old bigint;
  v_new bigint;
  v_gross bigint;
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

    select p.new_grand_total, p.gt_reset_counter into v_prev_new, v_prev_reset
    from public.z_readings p
    where p.till_id = new.till_id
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
    values (new.event_id, new.business_id, new.store_id, new.till_id, new.business_date, v_z, v_reset,
      t ->> 'firstInvoice', t ->> 'lastInvoice', v_gross,
      (t ->> 'scPwdVatRemoved')::bigint, (t ->> 'scDiscount')::bigint, (t ->> 'pwdDiscount')::bigint,
      (t ->> 'serviceCharge')::bigint, (t ->> 'serviceChargeVat')::bigint, (t ->> 'voidAmount')::bigint,
      (t ->> 'refundAmount')::bigint, (t ->> 'netSales')::bigint, (t ->> 'vatableSales')::bigint,
      (t ->> 'vatAmount')::bigint, (t ->> 'vatExemptSales')::bigint, (t ->> 'zeroRatedSales')::bigint,
      v_old, v_new, coalesce(v_ok, false))
    on conflict do nothing;
  exception
    when invalid_text_representation or null_value_not_allowed or numeric_value_out_of_range
      or invalid_parameter_value or datatype_mismatch or not_null_violation then
      null;
  end;
  return null;
end
$$;
revoke execute on function app.project_z_reading() from public, anon, authenticated;

create trigger journal_events_project_z after insert on public.journal_events
  for each row when (new.type = 'reading.z' and not new.training)
  execute function app.project_z_reading();

-- Per store and business date: Z sums, till/Z counts, warnings and training activity.
create view public.daily_sales with (security_invoker = true) as
with z as (
  select store_id, business_id, business_date,
    sum(gross_sales)::bigint as gross_sales, sum(sc_pwd_vat_removed)::bigint as sc_pwd_vat_removed,
    sum(sc_discount)::bigint as sc_discount, sum(pwd_discount)::bigint as pwd_discount,
    sum(service_charge)::bigint as service_charge, sum(service_charge_vat)::bigint as service_charge_vat,
    sum(void_amount)::bigint as void_amount, sum(refund_amount)::bigint as refund_amount,
    sum(net_sales)::bigint as net_sales, sum(vatable_sales)::bigint as vatable_sales,
    sum(vat_amount)::bigint as vat_amount, sum(vat_exempt_sales)::bigint as vat_exempt_sales,
    sum(zero_rated_sales)::bigint as zero_rated_sales,
    count(*) as z_count, count(*) filter (where not continuity_ok) as continuity_warnings
  from public.z_readings group by store_id, business_id, business_date
), tr as (
  select store_id, business_id, business_date, count(*) as training_event_count
  from public.journal_events where training group by store_id, business_id, business_date
)
select coalesce(z.store_id, tr.store_id) as store_id,
  coalesce(z.business_id, tr.business_id) as business_id,
  coalesce(z.business_date, tr.business_date) as business_date,
  coalesce(z.gross_sales, 0)::bigint as gross_sales,
  coalesce(z.sc_pwd_vat_removed, 0)::bigint as sc_pwd_vat_removed,
  coalesce(z.sc_discount, 0)::bigint as sc_discount,
  coalesce(z.pwd_discount, 0)::bigint as pwd_discount,
  coalesce(z.service_charge, 0)::bigint as service_charge,
  coalesce(z.service_charge_vat, 0)::bigint as service_charge_vat,
  coalesce(z.void_amount, 0)::bigint as void_amount,
  coalesce(z.refund_amount, 0)::bigint as refund_amount,
  coalesce(z.net_sales, 0)::bigint as net_sales,
  coalesce(z.vatable_sales, 0)::bigint as vatable_sales,
  coalesce(z.vat_amount, 0)::bigint as vat_amount,
  coalesce(z.vat_exempt_sales, 0)::bigint as vat_exempt_sales,
  coalesce(z.zero_rated_sales, 0)::bigint as zero_rated_sales,
  (select count(*) from public.tills t
    where t.store_id = coalesce(z.store_id, tr.store_id) and t.active) as till_count,
  coalesce(z.z_count, 0) as z_count,
  coalesce(z.continuity_warnings, 0) as continuity_warnings,
  coalesce(tr.training_event_count, 0) as training_event_count
from z full outer join tr using (store_id, business_id, business_date);

-- Missing seq ranges per till (Annex E item 7), as gaps-and-islands over generate_series.
create view public.journal_gaps with (security_invoker = true) as
with mx as (
  select business_id, store_id, till_id, max(seq) as max_seq
  from public.journal_events group by business_id, store_id, till_id
), missing as (
  select mx.business_id, mx.store_id, mx.till_id, s.n
  from mx
  cross join lateral generate_series(1, mx.max_seq) as s(n)
  where not exists (select 1 from public.journal_events j where j.till_id = mx.till_id and j.seq = s.n)
)
select business_id, store_id, till_id, min(n) as gap_from, max(n) as gap_to
from (
  select m.*, m.n - row_number() over (partition by m.till_id order by m.n) as grp from missing m
) g
group by business_id, store_id, till_id, grp;

grant select on public.daily_sales, public.journal_gaps to authenticated, service_role;
