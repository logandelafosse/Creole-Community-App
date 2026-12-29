-- 0166 withdrawn stories say so: the preview of a withdrawn story's post has "withdrawn": true, so
-- that the app keeps the story and its comments and no longer opens a page that is gone. The key
-- isn't there otherwise, and leaves again when the story returns (sources.refresh_story, 0162).
-- sources.withdraw_story (0163) brings the preview up to date too, as a withdrawal by itself does.
-- A story withdrawn after 0162 and before this file keeps its old preview, without the key, until it
-- returns; none is rewritten here, because every feed is still off.
--
-- Security summary: who reads which post is unchanged. A member who can read the post also learns
-- that its publisher took the story down. Both functions keep their arguments, rights and checks.

-- As in 0162, plus withdrawn.
create or replace function sources.story_preview(article_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'headline', a.headline, 'teaser', a.teaser, 'author', a.author,
    'published_at', a.published_at, 'image_url', a.image_url, 'section', a.section,
    'url', a.url,
    'withdrawn', case when a.withdrawn_at is not null then true end,
    'versions', (
      select jsonb_object_agg(v.language, jsonb_build_object(
        'headline', v.headline, 'teaser', v.teaser, 'url', v.url, 'image_url', v.image_url,
        'published_at', v.published_at, 'section_name', f.section_name))
      from sources.article_versions v
      join sources.feeds f on f.feed_id = v.feed_id
      where v.article_id = a.article_id and (v.missed_reads < 2 or a.withdrawn_at is not null))))
  from sources.articles a
  where a.article_id = story_preview.article_id
$$;

-- As in 0163, plus the last statement.
create or replace function sources.withdraw_story(article_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  story sources.articles;
begin
  perform from sources.sources s
  where s.source_key = (
    select a.source_key from sources.articles a where a.article_id = withdraw_story.article_id)
  for no key update;
  select * into story from sources.articles a where a.article_id = withdraw_story.article_id;
  if not found then
    raise exception 'kv:not_found';
  elsif story.withdrawn_at is not null then
    return;
  end if;
  update sources.article_versions v set missed_reads = 2, gone_at = coalesce(v.gone_at, now())
  where v.article_id = story.article_id;
  update sources.articles a
  set withdrawn_at = now(),
      withdrawn_in_feed = content.switch_subject_in_feed(
        s.page_actor_id, 'article', a.article_id, false)
  from sources.sources s
  where a.article_id = story.article_id and s.source_key = a.source_key;
  perform kernel.emit('article.withdrawn', jsonb_build_object('article_id', story.article_id));
  perform sources.refresh_story(story.article_id);
end
$$;
