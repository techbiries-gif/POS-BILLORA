-- A small pgTAP-compatible subset, used only where the real pgTAP extension is not installed
-- (local PostgreSQL without Docker). Test files must use only these functions so they run
-- unchanged under `supabase test db` with real pgTAP.
--
-- Supported: plan, no_plan, finish, ok, pass, fail, is, isnt, cmp_ok, diag,
--            results_eq (query vs query | query vs array), set_eq (query vs query | array),
--            bag_eq (query vs query), is_empty, isnt_empty,
--            throws_ok, throws_like, lives_ok, has_table, has_function.
-- Installed in schema "extensions" (as on Supabase); the test database search_path includes it.

create function extensions._tap_init() returns void
language plpgsql
as $$
begin
  if to_regclass('pg_temp.__tap_state') is null then
    create temp table __tap_state (planned int, run int not null default 0, failed int not null default 0);
    grant all on table __tap_state to public;
    insert into __tap_state values (null, 0, 0);
  end if;
end
$$;

create function extensions.plan(n integer) returns setof text
language plpgsql
as $$
begin
  perform extensions._tap_init();
  update __tap_state set planned = n;
  return next '1..' || n;
end
$$;

create function extensions.no_plan() returns setof boolean
language plpgsql
as $$
begin
  perform extensions._tap_init();
  return;
end
$$;

create function extensions._tap_record(ok boolean, descr text, diagnostics text default null)
returns text
language plpgsql
as $$
declare
  n int;
  line text;
begin
  perform extensions._tap_init();
  update __tap_state
     set run = run + 1,
         failed = failed + case when coalesce(ok, false) then 0 else 1 end
  returning run into n;
  line := case when coalesce(ok, false) then 'ok ' else 'not ok ' end || n
          || case when coalesce(descr, '') <> '' then ' - ' || descr else '' end;
  if not coalesce(ok, false) and diagnostics is not null then
    line := line || E'\n' || regexp_replace('# ' || diagnostics, E'\n', E'\n# ', 'g');
  end if;
  return line;
end
$$;

create function extensions.diag(msg text) returns text
language sql
as $$ select '# ' || msg $$;

create function extensions.ok(b boolean, descr text default '') returns text
language sql
as $$ select extensions._tap_record(b, descr, case when b is null then 'got NULL' end) $$;

create function extensions.pass(descr text default '') returns text
language sql
as $$ select extensions._tap_record(true, descr) $$;

create function extensions.fail(descr text default '') returns text
language sql
as $$ select extensions._tap_record(false, descr) $$;

create function extensions.is(have anyelement, want anyelement, descr text default '')
returns text
language plpgsql
as $$
begin
  return extensions._tap_record(
    have is not distinct from want, descr,
    'have: ' || coalesce(have::text, 'NULL') || E'\nwant: ' || coalesce(want::text, 'NULL'));
end
$$;

create function extensions.isnt(have anyelement, want anyelement, descr text default '')
returns text
language plpgsql
as $$
begin
  return extensions._tap_record(
    have is distinct from want, descr,
    'have: ' || coalesce(have::text, 'NULL') || E'\nshould differ from it');
end
$$;

create function extensions.cmp_ok(have anyelement, op text, want anyelement, descr text default '')
returns text
language plpgsql
as $$
declare
  result boolean;
begin
  execute format('select $1 %s $2', op) into result using have, want;
  return extensions._tap_record(
    coalesce(result, false), descr,
    coalesce(have::text, 'NULL') || ' ' || op || ' ' || coalesce(want::text, 'NULL') || ' is false');
end
$$;

-- Rows of a query as an ordered array of text (row-literal form).
create function extensions._tap_rows(q text) returns text[]
language plpgsql
as $$
declare
  out text[];
begin
  execute format('select coalesce(array_agg(t::text), ''{}'') from (%s) t', q) into out;
  return out;
end
$$;

create function extensions._tap_rows_sorted(q text) returns text[]
language plpgsql
as $$
declare
  out text[];
begin
  execute format('select coalesce(array_agg(t::text order by t::text), ''{}'') from (%s) t', q)
    into out;
  return out;
end
$$;

create function extensions._tap_array_rows(a anyarray) returns text[]
language sql
as $$ select coalesce(array_agg(x::text), '{}') from unnest(a) x $$;

-- First column of a query as an ordered array of text (for comparisons against an array).
create function extensions._tap_col(q text) returns text[]
language plpgsql
as $$
declare
  out text[];
begin
  execute format('select coalesce(array_agg(x::text), ''{}'') from (%s) t(x)', q) into out;
  return out;
end
$$;

create function extensions.results_eq(have text, want text, descr text default '') returns text
language plpgsql
as $$
declare
  h text[] := extensions._tap_rows(have);
  w text[] := extensions._tap_rows(want);
begin
  return extensions._tap_record(h = w, descr, 'have: ' || h::text || E'\nwant: ' || w::text);
end
$$;

create function extensions.results_eq(have text, want anyarray, descr text default '')
returns text
language plpgsql
as $$
declare
  h text[] := extensions._tap_col(have);
  w text[] := extensions._tap_array_rows(want);
begin
  return extensions._tap_record(h = w, descr, 'have: ' || h::text || E'\nwant: ' || w::text);
end
$$;

create function extensions.set_eq(have text, want text, descr text default '') returns text
language plpgsql
as $$
declare
  h text[];
  w text[];
begin
  execute format('select coalesce(array_agg(distinct t::text order by t::text), ''{}'') from (%s) t', have) into h;
  execute format('select coalesce(array_agg(distinct t::text order by t::text), ''{}'') from (%s) t', want) into w;
  return extensions._tap_record(h = w, descr, 'have: ' || h::text || E'\nwant: ' || w::text);
end
$$;

create function extensions.set_eq(have text, want anyarray, descr text default '') returns text
language plpgsql
as $$
declare
  h text[];
  w text[];
begin
  execute format('select coalesce(array_agg(distinct x::text order by x::text), ''{}'') from (%s) t(x)', have) into h;
  select coalesce(array_agg(distinct x order by x), '{}') into w
    from unnest(extensions._tap_array_rows(want)) x;
  return extensions._tap_record(h = w, descr, 'have: ' || h::text || E'\nwant: ' || w::text);
end
$$;

create function extensions.bag_eq(have text, want text, descr text default '') returns text
language plpgsql
as $$
declare
  h text[] := extensions._tap_rows_sorted(have);
  w text[] := extensions._tap_rows_sorted(want);
begin
  return extensions._tap_record(h = w, descr, 'have: ' || h::text || E'\nwant: ' || w::text);
end
$$;

create function extensions.is_empty(q text, descr text default '') returns text
language plpgsql
as $$
declare
  h text[] := extensions._tap_rows(q);
begin
  return extensions._tap_record(cardinality(h) = 0, descr, 'unexpected rows: ' || h::text);
end
$$;

create function extensions.isnt_empty(q text, descr text default '') returns text
language plpgsql
as $$
declare
  h text[] := extensions._tap_rows(q);
begin
  return extensions._tap_record(cardinality(h) > 0, descr, 'query returned no rows');
end
$$;

-- throws_ok(sql [, errcode] [, errmsg] [, description]) with pgTAP's overload rules:
--   (sql)                         any error
--   (sql, x)                      x is an errcode when 5 chars long, otherwise the message
--   (sql, x, y)                   (errcode, errmsg) when x is 5 chars long, else (errmsg, description)
--   (sql, errcode, errmsg, descr)
create function extensions._tap_throws(q text, code text, msg text, descr text) returns text
language plpgsql
as $$
begin
  begin
    execute q;
  exception when others then
    if (code is null or sqlstate = code) and (msg is null or sqlerrm = msg) then
      return extensions._tap_record(true, descr);
    end if;
    return extensions._tap_record(false, descr,
      'caught: ' || sqlstate || ': ' || sqlerrm || E'\nwanted: '
      || coalesce(code, '*') || ': ' || coalesce(msg, '*'));
  end;
  return extensions._tap_record(false, descr,
    'no exception; wanted: ' || coalesce(code, '*') || ': ' || coalesce(msg, '*'));
end
$$;

create function extensions.throws_ok(q text) returns text
language sql
as $$ select extensions._tap_throws(q, null, null, 'threw an exception') $$;

create function extensions.throws_ok(q text, x text) returns text
language sql
as $$
  select case when octet_length(x) = 5
    then extensions._tap_throws(q, x, null, 'threw ' || x)
    else extensions._tap_throws(q, null, x, 'threw ' || x) end
$$;

create function extensions.throws_ok(q text, x text, y text) returns text
language sql
as $$
  select case when octet_length(x) = 5
    then extensions._tap_throws(q, x, y, 'threw ' || x || ': ' || coalesce(y, ''))
    else extensions._tap_throws(q, null, x, y) end
$$;

create function extensions.throws_ok(q text, code text, msg text, descr text) returns text
language sql
as $$ select extensions._tap_throws(q, code, msg, descr) $$;

create function extensions.throws_like(q text, pattern text, descr text default '') returns text
language plpgsql
as $$
begin
  begin
    execute q;
  exception when others then
    return extensions._tap_record(sqlerrm like pattern, descr,
      'error message: ' || sqlerrm || E'\ndoes not match: ' || pattern);
  end;
  return extensions._tap_record(false, descr, 'no exception thrown');
end
$$;

create function extensions.lives_ok(q text, descr text default '') returns text
language plpgsql
as $$
begin
  begin
    execute q;
  exception when others then
    return extensions._tap_record(false, descr, 'died: ' || sqlstate || ': ' || sqlerrm);
  end;
  return extensions._tap_record(true, descr);
end
$$;

create function extensions.has_table(schema_name name, table_name name, descr text default '')
returns text
language sql
as $$
  select extensions._tap_record(
    exists(select 1 from pg_tables where schemaname = schema_name and tablename = table_name),
    descr)
$$;

create function extensions.has_function(schema_name name, fn_name name, descr text default '')
returns text
language sql
as $$
  select extensions._tap_record(
    exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = schema_name and p.proname = fn_name),
    descr)
$$;

create function extensions.finish() returns setof text
language plpgsql
as $$
declare
  s record;
begin
  perform extensions._tap_init();
  select * into s from __tap_state;
  if s.planned is not null and s.planned <> s.run then
    return next '# Looks like you planned ' || s.planned || ' tests but ran ' || s.run;
  end if;
  if s.failed > 0 then
    return next '# Looks like you failed ' || s.failed || ' test' ||
      case when s.failed = 1 then '' else 's' end || ' of ' || s.run;
  end if;
  return;
end
$$;

grant execute on all functions in schema extensions to public;
