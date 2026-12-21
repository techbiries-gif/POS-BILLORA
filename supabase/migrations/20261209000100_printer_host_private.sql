-- Printer hosts must be on the store's local network (round 7 decision #3).
-- The print helper on the till can only reach private addresses and answers 400 printer_not_private
-- for anything else, so the back office and the database refuse them up front.
--
-- app.is_private_printer_host mirrors isPrivateHost in packages/core/src/net/private-host.ts:
-- RFC 1918 (10/8, 172.16/12, 192.168/16), link-local 169.254/16, `.local` names, IPv6 link-local
-- fe80::/10 and ULA fc00::/7. Never loopback, localhost, public addresses or other hostnames.
-- Both are checked against apps/print-helper/contract/cases/private-hosts.json.
create function app.is_private_printer_host(host text) returns boolean
language plpgsql immutable parallel safe set search_path = ''
as $$
declare
  m text[];
  v_parts int[] := '{}';
  p text;
  a int;
  b int;
  h text;
  groups text[];
  g text;
  first_group int;
  labels text[];
  l text;
begin
  if host is null or length(host) = 0 or length(host) > 253 then
    return false;
  end if;

  m := regexp_match(host, '^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$');
  if m is not null then
    foreach p in array m loop
      if length(p) > 1 and left(p, 1) = '0' then return false; end if;
      if p::int > 255 then return false; end if;
      v_parts := v_parts || p::int;
    end loop;
    a := v_parts[1];
    b := v_parts[2];
    return a = 10
      or (a = 172 and b between 16 and 31)
      or (a = 192 and b = 168)
      or (a = 169 and b = 254);
  end if;

  if position(':' in host) > 0 then
    h := lower(host);
    if left(h, 1) = '[' and right(h, 1) = ']' then h := substr(h, 2, length(h) - 2); end if;
    if h !~ '^[0-9a-f:]+$' or position(':' in h) = 0 then return false; end if;
    groups := string_to_array(h, ':');
    if array_length(groups, 1) > 8 then return false; end if;
    foreach g in array groups loop
      if length(g) > 4 then return false; end if;
    end loop;
    if groups[1] = '' then return false; end if; -- "::" forms are never private
    first_group := ('x' || lpad(groups[1], 4, '0'))::bit(16)::int;
    return (first_group between x'fe80'::int and x'febf'::int)
      or (first_group between x'fc00'::int and x'fdff'::int);
  end if;

  h := lower(host);
  if right(h, 6) <> '.local' then return false; end if;
  if length(h) = 6 then return false; end if; -- bare ".local"
  labels := string_to_array(left(h, length(h) - 6), '.');
  foreach l in array labels loop
    if l !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$' then return false; end if;
  end loop;
  return true;
end
$$;
revoke execute on function app.is_private_printer_host(text) from public, anon;
grant execute on function app.is_private_printer_host(text) to authenticated, service_role;

-- A trigger rather than a CHECK constraint: it only judges inserts and edits of the host, so a
-- legacy row that points at a public address stays usable (rename, deactivate) until its host is
-- corrected, whereas even a NOT VALID check would reject every later update of that row.
create function app.printers_check_host() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.host is distinct from old.host then
    if not app.is_private_printer_host(new.host) then
      raise exception 'printer_host_not_private'
        using errcode = 'P0001',
              hint = 'Printers must be on the store''s local network, e.g. 192.168.1.50 or printer.local.';
    end if;
  end if;
  return new;
end
$$;
revoke execute on function app.printers_check_host() from public, anon, authenticated;

create trigger printers_check_host before insert or update on public.printers
  for each row execute function app.printers_check_host();
