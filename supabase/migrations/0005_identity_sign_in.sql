-- 0005 identity sign-in methods (K27): the sign-in screen renders this list,
-- so turning a method off or reordering it is a data change, not a release.
-- Visitors read it before they have an account, so anon may read this one
-- table (enabled rows only) and nothing else in identity.

grant usage on schema identity to anon;
grant select on identity.sign_in_methods to anon;
alter policy sign_in_methods_enabled on identity.sign_in_methods to anon, authenticated;

create function api.list_sign_in_methods()
returns table (id text)
language sql
stable
set search_path = ''
as $$
  select m.id from identity.sign_in_methods m where m.enabled order by m.sort, m.id
$$;

revoke execute on function api.list_sign_in_methods() from public;
grant execute on function api.list_sign_in_methods() to anon, authenticated, service_role;
