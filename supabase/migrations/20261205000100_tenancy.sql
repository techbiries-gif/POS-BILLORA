-- Tenancy: businesses, memberships, platform admins and the RLS helper functions.

create schema if not exists app;
grant usage on schema app to anon, authenticated, service_role;

-- Reusable trigger: keeps updated_at current.
create function app.touch_updated_at() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end
$$;

create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  registered_name text not null,
  trade_name text,
  tin text not null check (tin ~ '^\d{9}$'),
  head_office_branch_code text not null default '00000' check (head_office_branch_code ~ '^\d{3,5}$'),
  registered_address text not null,
  vat_registered boolean not null,
  masterdata_version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger businesses_touch_updated_at
  before update on public.businesses
  for each row execute function app.touch_updated_at();

create table public.memberships (
  business_id uuid not null references public.businesses (id) on delete restrict,
  user_id uuid not null references auth.users (id) on delete restrict,
  role text not null check (role in ('owner', 'admin')),
  primary key (business_id, user_id)
);
create index memberships_user_id_idx on public.memberships (user_id);

create table public.platform_admins (
  user_id uuid primary key references auth.users (id) on delete restrict,
  added_at timestamptz not null default now()
);

alter table public.businesses enable row level security;
alter table public.memberships enable row level security;
alter table public.platform_admins enable row level security;

-- Defence in depth: no direct writes by API roles, regardless of policies.
revoke insert, update, delete, truncate on public.businesses from anon, authenticated;
-- Owners/admins may edit the BIR details only; masterdata_version and timestamps are system-kept.
grant update (registered_name, trade_name, tin, head_office_branch_code, registered_address,
  vat_registered) on public.businesses to authenticated;
revoke insert, update, delete, truncate on public.memberships from anon, authenticated;
revoke insert, update, delete, truncate on public.platform_admins from anon, authenticated;

-- Helper functions (policies call them as (select app.fn())).
create function app.is_platform_admin() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.platform_admins where user_id = (select auth.uid()))
$$;

create function app.my_business_ids() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select business_id from public.memberships where user_id = (select auth.uid())
$$;

create function app.has_role(b uuid, roles text[]) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships
    where business_id = b and user_id = (select auth.uid()) and role = any (roles)
  )
$$;

create function app.hub_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select case when (select auth.jwt()) -> 'app_metadata' ->> 'kind' = 'hub'
    then ((select auth.jwt()) -> 'app_metadata' ->> 'hub_id')::uuid end
$$;

create function app.hub_store_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select case when (select auth.jwt()) -> 'app_metadata' ->> 'kind' = 'hub'
    then ((select auth.jwt()) -> 'app_metadata' ->> 'store_id')::uuid end
$$;

create function app.hub_business_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select case when (select auth.jwt()) -> 'app_metadata' ->> 'kind' = 'hub'
    then ((select auth.jwt()) -> 'app_metadata' ->> 'business_id')::uuid end
$$;

revoke execute on function
  app.is_platform_admin(), app.my_business_ids(), app.has_role(uuid, text[]),
  app.hub_id(), app.hub_store_id(), app.hub_business_id(), app.touch_updated_at()
  from public;
grant execute on function
  app.is_platform_admin(), app.my_business_ids(), app.has_role(uuid, text[]),
  app.hub_id(), app.hub_store_id(), app.hub_business_id(), app.touch_updated_at()
  to anon, authenticated, service_role;

-- Policies
create policy businesses_select on public.businesses for select to authenticated
  using (id in (select app.my_business_ids()) or (select app.is_platform_admin()));

create policy businesses_update on public.businesses for update to authenticated
  using (app.has_role(id, array['owner', 'admin']) or (select app.is_platform_admin()))
  with check (app.has_role(id, array['owner', 'admin']) or (select app.is_platform_admin()));

create policy memberships_select on public.memberships for select to authenticated
  using (business_id in (select app.my_business_ids()) or (select app.is_platform_admin()));

create policy platform_admins_select_self on public.platform_admins for select to authenticated
  using (user_id = (select auth.uid()));

-- Back-office bootstrap: who am I?
create function public.app_whoami() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'isPlatformAdmin', (select app.is_platform_admin()),
    'memberships', coalesce((
      select jsonb_agg(jsonb_build_object('businessId', m.business_id, 'role', m.role) order by m.business_id)
      from public.memberships m where m.user_id = (select auth.uid())
    ), '[]'::jsonb)
  )
$$;
revoke execute on function public.app_whoami() from public, anon;
grant execute on function public.app_whoami() to authenticated, service_role;
