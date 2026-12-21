-- Structural RLS / privilege coverage over the whole public and app schemas.
begin;
select plan(12);

-- 1. Every public table has row level security enabled.
select is_empty(
  $$ select tablename from pg_tables where schemaname = 'public' and not rowsecurity $$,
  'every public table has RLS enabled');

-- 2. Every public table has at least one policy, except the explicit deny-all tables below.
-- Deny-all allow-list (RLS enabled, NO policies, every privilege revoked from anon and authenticated;
-- they are reached only through security definer RPCs or the service role):
--   till_pairing_codes  code hashes; read through the till_pairing_status view / issue_till_pairing_code()
--   hub_claim_attempts  claim rate limiting, touched only by hub_claim() (definer)
--   hub_release_channels written by CI with the service role, read through hub_latest_release()
create temp table deny_all_tables (tablename text primary key);
insert into deny_all_tables values ('till_pairing_codes'), ('hub_claim_attempts'), ('hub_release_channels');

select is_empty(
  $$ select t.tablename from pg_tables t
     where t.schemaname = 'public'
       and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.tablename)
       and t.tablename not in (select tablename from deny_all_tables) $$,
  'every public table has a policy or is a listed deny-all table');

select is_empty(
  $$ select d.tablename from deny_all_tables d
     where exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = d.tablename)
        or not exists (select 1 from pg_tables t where t.schemaname = 'public' and t.tablename = d.tablename) $$,
  'deny-all list entries exist and have no policies (list is not stale)');

select is_empty(
  $$ select d.tablename || ' ' || r.rolname || ' ' || priv
     from deny_all_tables d
     cross join (values ('anon'), ('authenticated')) r(rolname)
     cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
     where has_table_privilege(r.rolname, ('public.' || d.tablename)::regclass, priv)
        or has_any_column_privilege(r.rolname, ('public.' || d.tablename)::regclass, 'SELECT, INSERT, UPDATE, REFERENCES') $$,
  'deny-all tables grant nothing to anon or authenticated');

-- 3. Every public view runs with the caller's rights.
select is_empty(
  $$ select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('v', 'm')
       and not (coalesce(c.reloptions, '{}') && array['security_invoker=true', 'security_invoker=on']) $$,
  'every public view has security_invoker');

-- 4. Every security definer function in public/app pins search_path.
select is_empty(
  $$ select n.nspname || '.' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'app') and p.prosecdef
       and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%') $$,
  'every security definer function has a fixed search_path');

-- 4b. ... and so does every other function (trigger functions included).
select is_empty(
  $$ select n.nspname || '.' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'app') and p.prokind = 'f'
       and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%') $$,
  'every public/app function has a fixed search_path');

-- 5. anon can execute almost nothing. Allow-list: the app.* RLS helpers (granted in Task 2; they return
-- empty / false / null for an anonymous caller and are harmless).
select is_empty(
  $$ select n.nspname || '.' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'app') and p.prokind = 'f'
       and has_function_privilege('anon', p.oid, 'EXECUTE')
       and (n.nspname || '.' || p.proname) not in (
         'app.is_platform_admin', 'app.my_business_ids', 'app.has_role',
         'app.hub_id', 'app.hub_store_id', 'app.hub_business_id') $$,
  'anon can execute only the allow-listed app.* helpers');

-- 5b. Till status can change only through the retire RPCs; the audit and report tables are read-only over the API.
select is_empty(
  $$ select r.rolname || ' ' || c.col || ' ' || p.priv
     from (values ('anon'), ('authenticated')) r(rolname)
     cross join (values ('status'), ('active'), ('retiring_since'), ('retired_at'), ('retired_by'),
       ('retired_final_seq')) c(col)
     cross join (values ('INSERT'), ('UPDATE')) p(priv)
     where has_column_privilege(r.rolname, 'public.tills', c.col, p.priv) $$,
  'API roles cannot write the till status / retire columns');
select is_empty(
  $$ select r.rolname || ' ' || t.tbl || ' ' || p.priv
     from (values ('anon'), ('authenticated')) r(rolname)
     cross join (values ('till_status_events'), ('till_sync_reports')) t(tbl)
     cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) p(priv)
     where has_table_privilege(r.rolname, ('public.' || t.tbl)::regclass, p.priv)
        or (p.priv in ('INSERT', 'UPDATE') and has_any_column_privilege(r.rolname, ('public.' || t.tbl)::regclass, p.priv)) $$,
  'till_status_events and till_sync_reports are read-only for API roles');

-- 6. Storage buckets exist and are private.
select is_empty(
  $$ select id from storage.buckets where id in ('hub-releases', 'hub-snapshots') and public $$,
  'hub-releases and hub-snapshots are private');
select is(
  (select count(*)::int from storage.buckets where id in ('hub-releases', 'hub-snapshots')), 2,
  'both hub buckets exist');

select * from finish();
rollback;
