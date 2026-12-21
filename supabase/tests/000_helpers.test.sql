-- Test helpers shared by every pgTAP file. This file runs first (files run in name order) and,
-- unlike the other test files, it is NOT wrapped in a rolled-back transaction: the `tests`
-- schema must outlive it. It only ever exists in local / CI test databases.
create schema if not exists tests;
grant usage on schema tests to public;

-- Creates an auth user and returns its id.
create or replace function tests.create_user(email text, app_meta jsonb default '{}'::jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := gen_random_uuid();
begin
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at)
  values (uid, email, app_meta, now());
  return uid;
end
$$;

-- Acts as a signed-in back-office user for the rest of the transaction.
create or replace function tests.as_user(uid uuid)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', uid, 'role', 'authenticated', 'app_metadata', '{}'::jsonb)::text,
    true);
  execute 'set local role authenticated';
end
$$;

-- Acts as a store hub: an authenticated user whose app_metadata carries kind = 'hub'.
create or replace function tests.ensure_hub(uid uuid, hub uuid, store uuid, business uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The hubs table arrives in a later migration; dynamic SQL keeps this file compiling without it.
  if to_regclass('public.hubs') is null then
    return;
  end if;
  if exists (select 1 from public.hubs where id = hub and store_id = store and business_id = business) then
    execute 'update public.hubs set auth_user_id = $1, revoked_at = null where id = $2' using uid, hub;
    return;
  end if;
  if exists (
    select 1 from public.hub_credentials_log l
    where l.hub_id = hub or l.hub_id in (select h.id from public.hubs h where h.store_id = store)
  ) then
    raise exception 'tests.ensure_hub: store % already has a hub with credentials-log rows', store;
  end if;
  execute 'delete from public.hubs where id = $1 or store_id = $2' using hub, store;
  execute 'insert into public.hubs (id, business_id, store_id, auth_user_id, hostname)
    values ($1, $2, $3, $4, $5)'
    using hub, business, store, uid, 'h-test-' || left(hub::text, 8) || '.hub.test.invalid';
end
$$;

create or replace function tests.as_hub(uid uuid, hub uuid, store uuid, business uuid)
returns void
language plpgsql
as $$
begin
  perform tests.ensure_hub(uid, hub, store, business);
  perform set_config('request.jwt.claims',
    jsonb_build_object(
      'sub', uid,
      'role', 'authenticated',
      'app_metadata', jsonb_build_object(
        'kind', 'hub', 'hub_id', hub, 'store_id', store, 'business_id', business)
    )::text,
    true);
  execute 'set local role authenticated';
end
$$;

create or replace function tests.as_anon()
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  execute 'set local role anon';
end
$$;

create or replace function tests.as_service()
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  execute 'set local role service_role';
end
$$;

-- Back to the database owner (postgres on Supabase): no JWT, no RLS role.
create or replace function tests.as_owner()
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', '', true);
  execute 'reset role';
end
$$;

grant execute on all functions in schema tests to public;

select plan(1);
select ok(true, 'test helpers installed');
select * from finish();
