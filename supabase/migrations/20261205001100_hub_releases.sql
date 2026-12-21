-- Hub releases (self-updating hubs with rollback) and snapshot storage.
-- hub_release_channels is written by CI with the service role only; hubs read it through hub_latest_release().

create table public.hub_release_channels (
  channel text primary key,
  version text not null,
  path text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  signature text not null,
  min_helper_version text not null,
  published_at timestamptz not null default now()
);
alter table public.hub_release_channels enable row level security;
revoke all on public.hub_release_channels from anon, authenticated;
grant all on public.hub_release_channels to service_role;

-- The latest release of the hub's own channel (hubs.release_channel), or of an explicit channel.
create function public.hub_latest_release(p_channel text default null) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_hub uuid := app.hub_id();
  v_channel text;
  r public.hub_release_channels%rowtype;
begin
  if v_hub is null then
    raise exception 'not_a_hub' using errcode = '42501';
  end if;
  select coalesce(p_channel, h.release_channel) into v_channel from public.hubs h where h.id = v_hub;
  select * into r from public.hub_release_channels where channel = v_channel;
  if not found then
    raise exception 'release_not_found' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'version', r.version,
    'path', r.path,
    'sha256', r.sha256,
    'signature', r.signature,
    'minHelperVersion', r.min_helper_version);
end
$$;
revoke execute on function public.hub_latest_release(text) from public, anon;
grant execute on function public.hub_latest_release(text) to authenticated;

-- Private buckets.
insert into storage.buckets (id, name, public)
values ('hub-releases', 'hub-releases', false), ('hub-snapshots', 'hub-snapshots', false)
on conflict (id) do nothing;

-- Hubs download releases.
create policy hub_releases_read on storage.objects for select to authenticated
  using (bucket_id = 'hub-releases' and (select app.hub_id()) is not null);

-- A hub uploads snapshots only under <its store_id>/ and reads them back (restore onto a replacement box).
-- No update or delete policy exists, so snapshots are write-once for everyone but the service role.
create policy hub_snapshots_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'hub-snapshots' and (storage.foldername(name))[1] = (select app.hub_store_id())::text);
create policy hub_snapshots_hub_read on storage.objects for select to authenticated
  using (bucket_id = 'hub-snapshots' and (storage.foldername(name))[1] = (select app.hub_store_id())::text);

-- Platform admins read snapshots for support.
create policy hub_snapshots_admin_read on storage.objects for select to authenticated
  using (bucket_id = 'hub-snapshots' and (select app.is_platform_admin()));
