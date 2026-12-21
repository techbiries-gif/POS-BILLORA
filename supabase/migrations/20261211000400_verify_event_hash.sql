-- Pre-merge review: the cloud verifies every event's hash and chain link before storing it.
--
-- The cloud copy of the journal is the BIR audit copy. Until now hub_push_events checked the SHAPE of the hash
-- (64 hex characters) and the chain LINKS, but never recomputed the hash, so a tampered payload with a stale
-- hash was stored. Now each event is accepted only if
--   * its prevHash is the stored hash of seq-1 of the same till (seq 1: the genesis hash), and the stored
--     seq+1, if any, points back at this event's hash (gap fills cannot break an existing link), and
--   * its hash equals SHA-256 (hex) of canonicalJson(event without `hash`), byte for byte what core's
--     hashEvent computes (packages/core/src/journal/canonical.ts, chain.ts).
-- A failing event is rejected per event with reason 'chain_break' or 'hash_mismatch' and never stored.
--
-- This is done in SQL, not in an Edge Function, because the hub calls the RPC directly through PostgREST
-- (apps/hub/src/cloud/supabase.ts: rpc('hub_push_events')); an Edge Function check would be bypassable.
--
-- canonicalJson, exactly: object keys sorted by UTF-16 code unit, no whitespace, strings as JSON.stringify
-- writes them, numbers as JSON.stringify writes them. Postgres jsonb reorders keys (length, then bytes) and
-- keeps number scale, so this function serialises on its own. Strings: jsonb's text output escapes the same
-- characters as JSON.stringify (" \ \b \f \n \r \t, other control characters as lower-case \u00xx, everything
-- else, including U+007F, U+2028 and non-BMP characters, as raw UTF-8). Numbers: core only emits integers
-- (centavos, counters) and short decimals; integers up to 2^53 and decimals of up to 15 significant digits
-- between 1e-6 and 1e21 print identically in both worlds (trailing zeros trimmed). Anything else raises, and
-- the event is rejected as 'invalid' rather than risk a hash that cannot be reproduced.

-- The UTF-16 code units of a string, to sort object keys the way JavaScript's Array.sort does.
create function app.utf16_units(p_s text) returns int[]
language sql immutable set search_path = ''
as $$
  select coalesce(array_agg(w.u order by c.ord, w.sub), '{}'::int[])
  from regexp_split_to_table(p_s, '') with ordinality c(ch, ord)
  cross join lateral unnest(case when ascii(c.ch) >= 65536
      then array[55296 + (ascii(c.ch) - 65536) / 1024, 56320 + (ascii(c.ch) - 65536) % 1024]
      else array[ascii(c.ch)] end) with ordinality w(u, sub)
$$;

create function app.canonical_json(p_v jsonb) returns text
language plpgsql immutable set search_path = ''
as $$
declare
  v_n numeric;
  v_digits text;
begin
  case jsonb_typeof(p_v)
    when 'null' then
      return 'null';
    when 'boolean' then
      return case when p_v = 'true'::jsonb then 'true' else 'false' end;
    when 'string' then
      return p_v::text;
    when 'number' then
      v_n := (p_v #>> '{}')::numeric;
      if v_n = trunc(v_n) then
        if abs(v_n) > 9007199254740992 then
          raise exception 'canonical_json: integer beyond 2^53';
        end if;
        return trunc(v_n)::text;
      end if;
      v_n := trim_scale(v_n);
      v_digits := ltrim(replace(abs(v_n)::text, '.', ''), '0');
      if abs(v_n) < 0.000001 or length(v_digits) > 15 then
        raise exception 'canonical_json: decimal not reproducible';
      end if;
      return v_n::text;
    when 'array' then
      return '[' || coalesce((select string_agg(app.canonical_json(x.v), ',' order by x.ord)
        from jsonb_array_elements(p_v) with ordinality x(v, ord)), '') || ']';
    else
      return '{' || coalesce((select string_agg(to_jsonb(k.key)::text || ':' || app.canonical_json(p_v -> k.key),
          ',' order by app.utf16_units(k.key))
        from jsonb_object_keys(p_v) k(key)), '') || '}';
  end case;
end
$$;

-- SHA-256 hex of canonicalJson(event without `hash`); core's hashEvent.
create function app.event_hash(p_e jsonb) returns text
language sql immutable set search_path = ''
as $$
  select encode(extensions.digest(convert_to(app.canonical_json(p_e - 'hash'), 'UTF8'), 'sha256'), 'hex')
$$;

-- Pure helpers, called only from hub_push_events (which runs as the hub's authenticated role). Not for anon.
revoke execute on function app.utf16_units(text), app.canonical_json(jsonb), app.event_hash(jsonb) from public, anon;
grant execute on function app.utf16_units(text), app.canonical_json(jsonb), app.event_hash(jsonb)
  to authenticated, service_role;

-- hub_push_events (previous definition: 20261210000100 section 9), plus the forward-link and hash checks ------
create or replace function public.hub_push_events(p_events jsonb) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  c_genesis constant text := repeat('0', 64);
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_iso constant text := '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$';
  c_types constant text[] := array['till.initialized', 'shift.opened', 'shift.closed', 'sale.completed',
    'line.voided', 'invoice.voided', 'refund.issued', 'document.reprinted', 'drawer.opened',
    'print.result', 'training.started', 'training.ended', 'reading.x', 'reading.z', 'till.retired'];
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
  v_touched uuid[] := '{}';
  v_t uuid;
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
        -- exactly the 14 envelope fields: core hashes every field but `hash`, so a stray key would be hashed
        -- here yet never stored, and the hub could not re-verify the chain it later fetches
        if (select count(*) from jsonb_object_keys(e)) <> 14 then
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
        -- 5b. nothing may follow the till's terminal event, and the terminal event cannot be slotted in
        -- before records the cloud already holds
        if exists (select 1 from public.journal_events j
                   where j.till_id = v_till and j.type = 'till.retired' and j.seq < v_seq)
           or ((e ->> 'type') = 'till.retired'
               and exists (select 1 from public.journal_events j where j.till_id = v_till and j.seq > v_seq)) then
          v_status := 'rejected'; v_reason := 'till_retired'; exit check_event;
        end if;
        -- 6. chain
        if (v_seq = 1) <> ((e ->> 'prevHash') = c_genesis) then
          v_status := 'rejected'; v_reason := 'chain_break'; exit check_event;
        end if;
        select j.hash into v_prev from public.journal_events j where j.till_id = v_till and j.seq = v_seq - 1;
        if found and v_prev <> e ->> 'prevHash' then
          v_status := 'rejected'; v_reason := 'chain_break'; exit check_event;
        end if;

        select j.prev_hash into v_prev from public.journal_events j where j.till_id = v_till and j.seq = v_seq + 1;
        if found and v_prev <> e ->> 'hash' then
          v_status := 'rejected'; v_reason := 'chain_break'; exit check_event;
        end if;
        -- 7. the hash must be the SHA-256 of the canonical JSON of every other field (core's hashEvent). The cloud
        -- copy is the BIR audit copy, so it never stores an event whose hash it cannot reproduce.
        if app.event_hash(e) <> e ->> 'hash' then
          v_status := 'rejected'; v_reason := 'hash_mismatch'; exit check_event;
        end if;

        insert into public.journal_events (event_id, business_id, store_id, till_id, seq, type,
          schema_version, occurred_at, occurred_at_raw, business_date, actor_id, training, payload,
          prev_hash, hash)
        values ((e ->> 'eventId')::uuid, (e ->> 'businessId')::uuid, (e ->> 'storeId')::uuid, v_till,
          v_seq, e ->> 'type', 1, (e ->> 'occurredAt')::timestamptz, e ->> 'occurredAt',
          (e ->> 'businessDate')::date, (e ->> 'actorId')::uuid, (e ->> 'training')::boolean,
          e -> 'payload', e ->> 'prevHash', e ->> 'hash');
        v_touched := v_touched || v_till;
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
  -- Complete retirements the journal now proves (a no-op unless the till sealed itself and the cloud holds its
  -- whole chain). A failure here must never undo accepted events, so it is contained.
  foreach v_t in array (select coalesce(array_agg(distinct x), '{}') from unnest(v_touched) x) loop
    begin
      perform app.complete_till_retire(v_t);
    exception when others then
      raise warning 'complete_till_retire failed for %: %', v_t, sqlerrm;
    end;
  end loop;
  return v_out;
end
$$;
