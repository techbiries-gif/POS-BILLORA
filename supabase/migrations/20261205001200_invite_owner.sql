-- invite-owner Edge Function support: the only path that creates an owner membership.

-- Called with the caller's JWT: platform admins only, and the business must exist.
create function public.invite_owner_check(p_business uuid) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not (select app.is_platform_admin()) then
    raise exception 'not_platform_admin' using errcode = '42501';
  end if;
  if not exists (select 1 from public.businesses where id = p_business) then
    raise exception 'business_not_found' using errcode = 'P0002';
  end if;
  return true;
end
$$;

-- Service role only: auth user id for an email, case-insensitive, or null.
create function public.auth_user_id_by_email(p_email text) returns uuid
language sql stable security definer set search_path = ''
as $$
  select id from auth.users where lower(email) = lower(p_email) limit 1
$$;

-- Service role only: idempotent owner membership. 'added' when a row was inserted or promoted.
create function public.add_business_owner(p_business uuid, p_user uuid) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  changed int;
begin
  insert into public.memberships (business_id, user_id, role)
  values (p_business, p_user, 'owner')
  on conflict (business_id, user_id) do update set role = 'owner'
    where public.memberships.role <> 'owner';
  get diagnostics changed = row_count;
  return case when changed > 0 then 'added' else 'exists' end;
end
$$;

revoke execute on function public.invite_owner_check(uuid) from public, anon;
grant execute on function public.invite_owner_check(uuid) to authenticated;
revoke execute on function public.auth_user_id_by_email(text), public.add_business_owner(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.auth_user_id_by_email(text), public.add_business_owner(uuid, uuid)
  to service_role;
