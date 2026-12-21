-- Round 9: an owner can finish retiring a till that never sent a record and was never paired.
--
-- What the cloud can prove about "never paired": a hub pairs a till only with a code that the cloud issued
-- (till_pairing_codes, issued by issue_till_pairing_code), and the hub only knows a till's records or token
-- after that. The cloud does not see pairings or tokens themselves, so the sound test is "no pairing code was
-- EVER issued for this till". The row in till_pairing_codes is replaced on re-issue and (below) dropped when a
-- till retires, so it is not evidence by itself; tills.pairing_code_first_issued_at is the permanent marker. It
-- is set only by app.store_till_pairing_code (a definer function) and is not in any API role's column grants,
-- so an owner cannot clear it. A till that was issued a code but never used it therefore still needs support:
-- the cloud cannot tell an unused code from one used offline at a hub that has not reported yet.

-- 1. The permanent marker, backfilled from codes already issued ------------------------------------------------
alter table public.tills add column pairing_code_first_issued_at timestamptz;
update public.tills t set pairing_code_first_issued_at = c.issued_at
  from public.till_pairing_codes c where c.till_id = t.id;

-- 2. retired_by learns 'owner' --------------------------------------------------------------------------------
alter table public.tills drop constraint tills_retired_by_check;
alter table public.tills add constraint tills_retired_by_check check (retired_by in ('till', 'override', 'owner'));

-- 3. Issuing a code locks the till row and sets the marker. The lock serialises with the finish RPC below: a
--    code is either issued first (finish refuses) or finish wins and issuing then sees 'retired' (till_inactive).
create or replace function app.store_till_pairing_code(p_till uuid, p_code text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tills%rowtype;
begin
  select * into t from public.tills where id = p_till for update;
  if not found then
    raise exception 'till_not_found' using errcode = 'P0002';
  end if;
  if not t.active then
    raise exception 'till_inactive' using errcode = 'P0001';
  end if;
  insert into public.till_pairing_codes (till_id, business_id, store_id, code_hash, expires_at, issued_by, issued_at)
  values (t.id, t.business_id, t.store_id, app.pairing_code_hash(p_code), now() + interval '24 hours',
          (select auth.uid()), now())
  on conflict (till_id) do update
    set business_id = excluded.business_id, store_id = excluded.store_id, code_hash = excluded.code_hash,
        expires_at = excluded.expires_at, issued_by = excluded.issued_by, issued_at = excluded.issued_at;
  update public.tills set pairing_code_first_issued_at = coalesce(pairing_code_first_issued_at, now())
    where id = t.id;
end
$$;
revoke execute on function app.store_till_pairing_code(uuid, text) from public, anon, authenticated;

-- 4. A retired till keeps no pairing code: an earlier code, issued but never used, can never pair it. (The hub
--    also refuses to pair a retired till; this removes the code from hub master data as well.)
create function app.drop_retired_till_pairing_code() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.till_pairing_codes where till_id = new.id;
  return null;
end
$$;
revoke execute on function app.drop_retired_till_pairing_code() from public, anon, authenticated;
create trigger tills_drop_pairing_code after update of status on public.tills
  for each row when (new.status = 'retired' and old.status <> 'retired')
  execute function app.drop_retired_till_pairing_code();

-- 5. The shared test: null when the till is unused, otherwise the reason it is not ------------------------------
create function app.till_unused_blocker(p_till uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select case
    when exists (select 1 from public.journal_events e where e.till_id = p_till)
      or exists (select 1 from public.till_sync_reports r
                 where r.till_id = p_till and (coalesce(r.head_seq, 0) > 0 or coalesce(r.unsent_sales, 0) > 0))
      then 'till_has_records'
    when exists (select 1 from public.tills t where t.id = p_till and t.pairing_code_first_issued_at is not null)
      or exists (select 1 from public.till_pairing_codes c where c.till_id = p_till)
      or exists (select 1 from public.till_sync_reports r where r.till_id = p_till and r.last_seen_at is not null)
      then 'till_was_paired'
  end
$$;
revoke execute on function app.till_unused_blocker(uuid) from public, anon, authenticated;

-- 6. The RPC ------------------------------------------------------------------------------------------------------
create function public.owner_finish_unused_till_retire(p_till uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tills%rowtype;
  v_blocker text;
begin
  -- Lock first: issuing a pairing code and hub_push_events also touch this row, so nothing can pair or record
  -- between the checks and the update.
  select * into t from public.tills where id = p_till for update;
  if not found then
    raise exception 'till_not_found' using errcode = 'P0002';
  end if;
  if not app.has_role(t.business_id, array['owner']) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if t.status <> 'retiring' then
    raise exception 'till_not_retiring' using errcode = 'P0001';
  end if;
  v_blocker := app.till_unused_blocker(p_till);
  if v_blocker is not null then
    raise exception '%', v_blocker using errcode = 'P0001';
  end if;
  perform app.log_till_status(t, 'retired', 'owner finished retiring: till never paired, no records', 'member');
  update public.tills
    set status = 'retired', retired_by = 'owner', retired_at = now(), retired_final_seq = null
    where id = p_till;
end
$$;
revoke execute on function public.owner_finish_unused_till_retire(uuid) from public, anon;
grant execute on function public.owner_finish_unused_till_retire(uuid) to authenticated;

-- 7. Reopening an owner-retired till is a support action like an override ------------------------------------------
-- (support_reopen_till already allows any retired till without a till.retired event; nothing to change.)

-- 8. The overview tells the back office whether "Finish retiring" applies ---------------------------------------------
drop function public.till_sync_overview(uuid);
create function public.till_sync_overview(p_store uuid)
returns table (
  till_id uuid, name text, status text, retiring_since timestamptz, retired_at timestamptz, retired_by text,
  cloud_contiguous_seq bigint, hub_contiguous_seq bigint, reported_head_seq bigint, unsent_sales int,
  last_seen_at timestamptz, sealed boolean, waiting_records bigint, can_finish_unused boolean)
language sql stable security definer set search_path = ''
as $$
  select t.id, t.name, t.status, t.retiring_since, t.retired_at, t.retired_by,
    c.seq, r.hub_contiguous_seq, r.head_seq, r.unsent_sales, r.last_seen_at,
    exists (select 1 from public.journal_events e where e.till_id = t.id and e.type = 'till.retired'),
    greatest(0, greatest(coalesce(r.head_seq, 0), coalesce(r.hub_contiguous_seq, 0)) - c.seq)::bigint,
    (t.status = 'retiring' and app.till_unused_blocker(t.id) is null)
  from public.tills t
  cross join lateral (select app.till_cloud_contiguous(t.id) as seq) c
  left join public.till_sync_reports r on r.till_id = t.id
  where t.store_id = p_store
    and (t.business_id in (select app.my_business_ids()) or (select app.is_platform_admin()))
  order by t.name, t.id
$$;
revoke execute on function public.till_sync_overview(uuid) from public, anon;
grant execute on function public.till_sync_overview(uuid) to authenticated;
