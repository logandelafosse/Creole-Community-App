-- media.orphans and media.purge_account found each registered referrer through
-- information_schema.columns, which only lists columns the caller has a privilege on.
-- A referrer the caller couldn't see dropped out silently, and its media looked orphaned
-- (media-cleanup would delete files still in use). Both now resolve referrers through
-- pg_catalog, which privileges don't filter, and refuse to run when one doesn't resolve.

-- One row per registered referrer; raises kv:invalid unless every row is an existing
-- uuid or uuid[] column.
create function media.referrer_columns()
returns table (table_schema name, table_name name, column_name name, is_array boolean)
language plpgsql
stable
set search_path = ''
as $$
declare
  x record;
  ty oid;
begin
  for x in select * from media.referrers order by 1, 2, 3 loop
    -- Catalog join, not to_regclass: that needs USAGE on the schema, the catalogs don't.
    select a.atttypid into ty
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid
    where n.nspname = x.table_schema and c.relname = x.table_name
      and a.attname = x.column_name and a.attnum > 0 and not a.attisdropped;
    if ty is null or ty not in ('uuid'::regtype, 'uuid[]'::regtype) then
      raise exception 'kv:invalid' using detail = format(
        'media referrer %s.%s.%s is not an existing uuid or uuid[] column',
        x.table_schema, x.table_name, x.column_name);
    end if;
    table_schema := x.table_schema;
    table_name := x.table_name;
    column_name := x.column_name;
    is_array := ty = 'uuid[]'::regtype;
    return next;
  end loop;
end
$$;

-- Same body as 0011 except for the referrer lookup.
create or replace function media.orphans(n integer default 100)
returns table (media_id uuid, bucket text, path text)
language plpgsql
stable
set search_path = ''
as $$
declare
  r record;
  refs text := '';
begin
  for r in select * from media.referrer_columns() loop
    refs := refs || format(
      case when r.is_array
        then ' and not exists (select from %I.%I t where m.media_id = any(t.%I))'
        else ' and not exists (select from %I.%I t where t.%I = m.media_id)' end,
      r.table_schema, r.table_name, r.column_name);
  end loop;

  return query execute format(
    'select m.media_id, m.bucket, m.path from media.media m
     where m.created_at < now() - make_interval(hours => $1) %s
     order by m.created_at limit $2', refs)
    using kernel.config_int('media.orphan_grace_hours', 24), greatest(1, least(coalesce(n, 100), 500));
end
$$;

create or replace function media.purge_account(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  ids uuid[];
  r record;
begin
  select array_agg(m.media_id) into ids from media.media m
  where m.owner_account_id = purge_account.account;
  if ids is null then
    return;
  end if;
  for r in select * from media.referrer_columns() loop
    if r.is_array then
      execute format('update %I.%I set %I = array(select v from unnest(%I) v
                        where not (v = any ($1))) where %I && $1',
        r.table_schema, r.table_name, r.column_name, r.column_name, r.column_name)
        using ids;
    else
      execute format('update %I.%I set %I = null where %I = any ($1)',
        r.table_schema, r.table_name, r.column_name, r.column_name)
        using ids;
    end if;
  end loop;
  delete from media.media m where m.media_id = any (ids);
end
$$;

revoke execute on function media.referrer_columns() from public, anon, authenticated;
grant execute on function media.referrer_columns() to service_role;
