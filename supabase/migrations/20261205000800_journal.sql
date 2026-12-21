-- Append-only journal (core JournalEvent envelope) and hub sync RPCs.

create table public.journal_events (
  event_id uuid primary key,
  cloud_seq bigint generated always as identity unique,
  business_id uuid not null references public.businesses (id) on delete restrict,
  store_id uuid not null references public.stores (id) on delete restrict,
  till_id uuid not null references public.tills (id) on delete restrict,
  seq bigint not null check (seq > 0),
  type text not null check (type in (
    'till.initialized', 'shift.opened', 'shift.closed', 'sale.completed', 'line.voided',
    'invoice.voided', 'refund.issued', 'document.reprinted', 'drawer.opened', 'print.result',
    'training.started', 'training.ended', 'reading.x', 'reading.z')),
  schema_version int not null,
  occurred_at timestamptz not null,
  -- The exact string the till sealed; timestamptz loses its text form and the hash covers it.
  occurred_at_raw text not null,
  business_date date not null,
  actor_id uuid not null,
  training boolean not null,
  payload jsonb not null,
  prev_hash text not null,
  hash text not null,
  document_no text,
  received_at timestamptz not null default now(),
  unique (till_id, seq)
);
create index journal_events_business_date_idx on public.journal_events (business_id, business_date);
create index journal_events_till_date_idx on public.journal_events (till_id, business_date);
create index journal_events_store_cloud_seq_idx on public.journal_events (store_id, cloud_seq);

-- document_no is derived from the payload: invoice number of a sale, slip number of a void/refund.
create function app.journal_set_document_no() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.document_no := case
    when new.type = 'sale.completed' then new.payload -> 'invoice' ->> 'documentNo'
    else new.payload ->> 'slipDocumentNo'
  end;
  return new;
end
$$;
create trigger journal_events_document_no before insert on public.journal_events
  for each row execute function app.journal_set_document_no();

-- Append-only, even for the table owner.
create function app.journal_append_only() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'journal_append_only' using errcode = 'P0001';
end
$$;
create trigger journal_events_no_update_delete before update or delete on public.journal_events
  for each row execute function app.journal_append_only();
create trigger journal_events_no_truncate before truncate on public.journal_events
  for each statement execute function app.journal_append_only();

alter table public.journal_events enable row level security;
revoke all on public.journal_events from public, anon;
revoke update, delete, truncate on public.journal_events from public, anon, authenticated, service_role;
grant select, insert on public.journal_events to authenticated, service_role;

-- A hub is not a member of the business and cannot read tills through RLS: definer helpers.
create function app.hub_owns_till(p_till uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.tills t
    where t.id = p_till
      and t.store_id = (select app.hub_store_id())
      and t.business_id = (select app.hub_business_id())
  )
$$;

-- 'owned' | 'elsewhere' (till exists but belongs to another store/business) | 'missing'
create function app.hub_till_status(p_till uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select case when t.store_id = (select app.hub_store_id())
                  and t.business_id = (select app.hub_business_id())
                then 'owned' else 'elsewhere' end
    from public.tills t where t.id = p_till
  ), 'missing')
$$;

revoke execute on function app.journal_set_document_no(), app.journal_append_only()
  from public, anon, authenticated;
revoke execute on function app.hub_owns_till(uuid), app.hub_till_status(uuid) from public, anon;
grant execute on function app.hub_owns_till(uuid), app.hub_till_status(uuid) to authenticated, service_role;

create or replace function app.till_has_events(till uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.journal_events where till_id = till) $$;

create policy journal_events_select_member on public.journal_events for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));
create policy journal_events_select_hub on public.journal_events for select to authenticated
  using (store_id = (select app.hub_store_id()));
create policy journal_events_insert_hub on public.journal_events for insert to authenticated
  with check (
    store_id = (select app.hub_store_id())
    and business_id = (select app.hub_business_id())
    and app.hub_owns_till(till_id)
  );

-- hub_push_events: each event is judged on its own.
create function public.hub_push_events(p_events jsonb) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  c_genesis constant text := repeat('0', 64);
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_iso constant text := '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$';
  c_types constant text[] := array['till.initialized', 'shift.opened', 'shift.closed', 'sale.completed',
    'line.voided', 'invoice.voided', 'refund.issued', 'document.reprinted', 'drawer.opened',
    'print.result', 'training.started', 'training.ended', 'reading.x', 'reading.z'];
  v_store uuid := app.hub_store_id();
  v_biz uuid := app.hub_business_id();
  v_out jsonb := '[]'::jsonb;
  e jsonb;
  v_id text;
  v_status text;
  v_reason text;
  v_seq bigint;
  v_till uuid;
  v_prev text;
  k text;
begin
  if v_store is null then
    raise exception 'not_a_hub' using errcode = '42501';
  end if;
  if p_events is null or jsonb_typeof(p_events) <> 'array' then
    raise exception 'invalid_batch' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_events) > 500 then
    raise exception 'batch_too_large' using errcode = 'P0001';
  end if;

  for e in select value from jsonb_array_elements(p_events) loop
    v_status := 'accepted';
    v_reason := null;
    v_id := case when jsonb_typeof(e) = 'object' then e ->> 'eventId' end;
    begin
      <<check_event>>
      loop
        -- 1. shape
        if jsonb_typeof(e) <> 'object' then
          v_status := 'rejected'; v_reason := 'invalid'; exit check_event;
        end if;
        foreach k in array array['eventId', 'businessId', 'storeId', 'tillId', 'actorId'] loop
          if jsonb_typeof(e -> k) is distinct from 'string' or (e ->> k) !~ c_uuid then
            v_status := 'rejected'; v_reason := 'invalid'; exit check_event;
          end if;
        end loop;
        if jsonb_typeof(e -> 'type') is distinct from 'string' or not ((e ->> 'type') = any (c_types))
           or e -> 'schemaVersion' is distinct from '1'::jsonb
           or jsonb_typeof(e -> 'seq') is distinct from 'number' or (e ->> 'seq') !~ '^[1-9][0-9]{0,15}$'
           or jsonb_typeof(e -> 'occurredAt') is distinct from 'string' or (e ->> 'occurredAt') !~ c_iso
           or jsonb_typeof(e -> 'businessDate') is distinct from 'string' or (e ->> 'businessDate') !~ '^\d{4}-\d{2}-\d{2}$'
           or jsonb_typeof(e -> 'training') is distinct from 'boolean'
           or jsonb_typeof(e -> 'payload') is distinct from 'object'
           or jsonb_typeof(e -> 'prevHash') is distinct from 'string' or (e ->> 'prevHash') !~ '^[0-9a-f]{64}$'
           or jsonb_typeof(e -> 'hash') is distinct from 'string' or (e ->> 'hash') !~ '^[0-9a-f]{64}$' then
          v_status := 'rejected'; v_reason := 'invalid'; exit check_event;
        end if;
        v_seq := (e ->> 'seq')::bigint;
        v_till := (e ->> 'tillId')::uuid;

        -- 2. store / business must match the hub's JWT
        if (e ->> 'storeId')::uuid <> v_store or (e ->> 'businessId')::uuid <> v_biz then
          v_status := 'rejected'; v_reason := 'wrong_store'; exit check_event;
        end if;
        -- 3. till ownership
        case app.hub_till_status(v_till)
          when 'missing' then v_status := 'rejected'; v_reason := 'unknown_till'; exit check_event;
          when 'elsewhere' then v_status := 'rejected'; v_reason := 'wrong_store'; exit check_event;
          else null;
        end case;

        -- 4. same event id
        select j.hash into v_prev from public.journal_events j where j.event_id = (e ->> 'eventId')::uuid;
        if found then
          v_status := case when v_prev = e ->> 'hash' then 'duplicate' else 'conflict' end;
          exit check_event;
        end if;
        -- 5. same (till, seq) under another id
        if exists (select 1 from public.journal_events j where j.till_id = v_till and j.seq = v_seq) then
          v_status := 'conflict'; exit check_event;
        end if;
        -- 6. chain
        if (v_seq = 1) <> ((e ->> 'prevHash') = c_genesis) then
          v_status := 'rejected'; v_reason := 'chain_break'; exit check_event;
        end if;
        select j.hash into v_prev from public.journal_events j where j.till_id = v_till and j.seq = v_seq - 1;
        if found and v_prev <> e ->> 'prevHash' then
          v_status := 'rejected'; v_reason := 'chain_break'; exit check_event;
        end if;

        insert into public.journal_events (event_id, business_id, store_id, till_id, seq, type,
          schema_version, occurred_at, occurred_at_raw, business_date, actor_id, training, payload,
          prev_hash, hash)
        values ((e ->> 'eventId')::uuid, (e ->> 'businessId')::uuid, (e ->> 'storeId')::uuid, v_till,
          v_seq, e ->> 'type', 1, (e ->> 'occurredAt')::timestamptz, e ->> 'occurredAt',
          (e ->> 'businessDate')::date, (e ->> 'actorId')::uuid, (e ->> 'training')::boolean,
          e -> 'payload', e ->> 'prevHash', e ->> 'hash');
        exit check_event;
      end loop;
    exception
      when unique_violation then
        v_status := 'conflict'; v_reason := null;
      when others then
        v_status := 'rejected'; v_reason := 'invalid';
    end;
    v_out := v_out || jsonb_build_array(jsonb_strip_nulls(
      jsonb_build_object('eventId', v_id, 'status', v_status, 'reason', v_reason)));
  end loop;
  return v_out;
end
$$;

create function public.hub_fetch_events(p_after_cloud_seq bigint default 0, p_limit int default 1000)
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_store uuid := app.hub_store_id();
  v_limit int := greatest(1, least(coalesce(p_limit, 1000), 1000));
  v_events jsonb;
  v_count int;
  v_last bigint;
begin
  if v_store is null then
    raise exception 'not_a_hub' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'eventId', j.event_id, 'businessId', j.business_id, 'storeId', j.store_id, 'tillId', j.till_id,
      'seq', j.seq, 'type', j.type, 'schemaVersion', j.schema_version,
      'occurredAt', j.occurred_at_raw, 'businessDate', to_char(j.business_date, 'YYYY-MM-DD'),
      'actorId', j.actor_id, 'training', j.training, 'payload', j.payload,
      'prevHash', j.prev_hash, 'hash', j.hash) order by j.cloud_seq), '[]'::jsonb),
    count(*), max(j.cloud_seq)
  into v_events, v_count, v_last
  from (
    select * from public.journal_events
    where store_id = v_store and cloud_seq > coalesce(p_after_cloud_seq, 0)
    order by cloud_seq limit v_limit
  ) j;
  return jsonb_build_object('events', v_events,
    'next', case when v_count = v_limit then to_jsonb(v_last) else 'null'::jsonb end);
end
$$;

-- Tills are not readable by hubs through RLS, so this one is a definer scoped to the JWT's store.
create function public.hub_till_cursors() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_store uuid := app.hub_store_id();
begin
  if v_store is null then
    raise exception 'not_a_hub' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('tillId', t.id, 'contiguousSeq', coalesce((
      select min(e.seq) from public.journal_events e
      where e.till_id = t.id
        and exists (select 1 from public.journal_events f where f.till_id = t.id and f.seq = 1)
        and not exists (select 1 from public.journal_events g where g.till_id = t.id and g.seq = e.seq + 1)
    ), 0)) order by t.id)
    from public.tills t where t.store_id = v_store
  ), '[]'::jsonb);
end
$$;

revoke execute on function public.hub_push_events(jsonb), public.hub_fetch_events(bigint, int),
  public.hub_till_cursors() from public, anon;
grant execute on function public.hub_push_events(jsonb), public.hub_fetch_events(bigint, int),
  public.hub_till_cursors() to authenticated;
