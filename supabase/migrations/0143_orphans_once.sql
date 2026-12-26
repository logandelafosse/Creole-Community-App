-- 0143 clean-up search: the ids in use are read once per run, not once per photo.
--
-- media.orphans asked, for each old photo, whether any column in media.referrers holds
-- it. For the array columns (post photos, claim proof, screenshots) no index or hash could
-- answer that, so each photo was compared with every row in turn, and the time grew four
-- times with each doubling: 5 seconds for 8,000 photos in as many posts. It now collects
-- every id in use first and compares the photos with that set, about 0.01 seconds for the
-- same. The answer is the same.
--
-- Grants stay: service_role only, and api.media_orphans is what media-cleanup calls.
create or replace function media.orphans(n integer default 100)
returns table (media_id uuid, bucket text, path text)
language plpgsql
stable
set search_path = ''
as $$
declare
  r record;
  used text := 'select null::uuid as id where false';
begin
  for r in select * from media.referrer_columns() loop
    used := used || format(
      case when r.is_array
        then ' union all select unnest(t.%3$I) from %1$I.%2$I t where t.%3$I <> ''{}'''
        else ' union all select t.%3$I from %1$I.%2$I t where t.%3$I is not null' end,
      r.table_schema, r.table_name, r.column_name);
  end loop;

  return query execute format(
    'with used as materialized (%s)
     select m.media_id, m.bucket, m.path from media.media m
     where m.created_at < now() - make_interval(hours => $1)
       and not exists (select from used u where u.id = m.media_id)
     order by m.created_at limit $2', used)
    using kernel.config_int('media.orphan_grace_hours', 24), greatest(1, least(coalesce(n, 100), 500));
end
$$;
