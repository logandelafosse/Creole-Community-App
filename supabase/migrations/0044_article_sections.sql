-- 0044 article sections (K76): the News tab's section picker. Names are the
-- sources' own, from each config (0042: name -> code), shown as supplied. One
-- row per code (the oldest source's name wins); inactive pages left out.

create function api.list_article_sections()
returns table (section_code text, name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  perform identity.require_participant(auth.uid());
  return query
  select distinct on (e.value) e.value, e.key
  from sources.sources s
  join actors.actors a on a.actor_id = s.page_actor_id and a.status = 'active'
  cross join lateral jsonb_each_text(
    case when jsonb_typeof(s.config -> 'sections') = 'object' then s.config -> 'sections'
         else '{}'::jsonb end) e
  order by e.value, s.created_at, s.source_key, e.key;
end
$$;

revoke execute on function api.list_article_sections() from public, anon, authenticated;
grant execute on function api.list_article_sections() to authenticated, service_role;
