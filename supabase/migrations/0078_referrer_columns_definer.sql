-- media.referrer_columns read media.referrers as its caller. That table has RLS on and no
-- policies, so a caller with select on it but without bypassrls saw no referrers and no
-- error, and media.orphans listed media that was still in use. The lookup now runs as its
-- owner; execute stays with the service role.
create or replace function media.referrer_columns()
returns table (table_schema name, table_name name, column_name name, is_array boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  x record;
  ty oid;
begin
  for x in select * from media.referrers order by 1, 2, 3 loop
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

revoke execute on function media.referrer_columns() from public, anon, authenticated;
grant execute on function media.referrer_columns() to service_role;
