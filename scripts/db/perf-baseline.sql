-- K102 query-plan baseline at launch size: time and buffers per call of the
-- feed, a post's comments and the conversation list. Run with
-- scripts/db/perf-baseline.sh (rolls back; prints one row per call).
-- Results go in docs/security/review-2026-12.md with the server they came from.
begin;

\set n_members 2000
\set n_posts 50000
\set n_groups 200
\set n_comments 100000
\set n_convs 500
\set viewer_convs 100
\set msgs_per_conv 40
\i scripts/db/perf-seed.sql

select count(*) as posts from content.posts \gset
select count(*) as comments from content.comments \gset
select count(*) as messages from messaging.messages \gset
\echo seeded :posts posts, :comments comments, :messages messages

-- One call of `sql` as `account`, three times: rows, the fastest and slowest
-- execution time, shared buffers of the last run (hit + read), and sequential
-- scans of posts, comments and messages across the three.
create function pg_temp.measure(label text, account uuid, sql text)
returns table (call text, rows bigint, best_ms numeric, worst_ms numeric, buffers bigint,
               seq_scans bigint)
language plpgsql as $$
declare
  rels regclass[] := array['content.posts', 'content.comments', 'messaging.messages'];
  plan json;
  times numeric[] := '{}';
  b bigint;
  a bigint;
begin
  b := (select sum(pg_stat_get_xact_numscans(r)) from unnest(rels) r);
  for i in 1..3 loop
    perform tests.set_member(account);
    execute 'explain (analyze, buffers, format json) ' || sql into plan;
    perform tests.reset_role();
    times := times || (plan -> 0 ->> 'Execution Time')::numeric;
  end loop;
  a := (select sum(pg_stat_get_xact_numscans(r)) from unnest(rels) r);
  return query select label, (plan -> 0 -> 'Plan' ->> 'Actual Rows')::bigint,
    round((select min(t) from unnest(times) t), 2), round((select max(t) from unnest(times) t), 2),
    (plan -> 0 -> 'Plan' ->> 'Shared Hit Blocks')::bigint
      + (plan -> 0 -> 'Plan' ->> 'Shared Read Blocks')::bigint,
    a - b;
end $$;

select g.group_id as pub_group from seed_groups g where g.g = 0 \gset
select actor_id as busy_actor from seed_members where i = 1 \gset

select * from pg_temp.measure('get_timeline everyone', :'v_id', 'select * from api.get_timeline(''everyone'')')
union all
select * from pg_temp.measure('get_timeline following', :'v_id', 'select * from api.get_timeline(''following'')')
union all
select * from pg_temp.measure('get_timeline group', :'v_id',
  format('select * from api.get_timeline(''group'', %L)', :'pub_group'))
union all
select * from pg_temp.measure('get_timeline actor', :'v_id',
  format('select * from api.get_timeline(''actor'', %L)', :'busy_actor'))
union all
select * from pg_temp.measure('list_comments (20,000 on the post)', :'v_id',
  format('select * from api.list_comments(%L)', :'hot_post'))
union all
select * from pg_temp.measure('list_conversations (100 of them)', :'v_id',
  'select * from api.list_conversations()')
union all
select * from pg_temp.measure('list_messages', :'v_id',
  format('select * from api.list_messages(%L)', :'conv_id'));

-- Members read most of their conversations: read each of the viewer's up to its
-- third newest message, then count unread from there.
insert into messaging.read_cursors (conversation_id, actor_id, last_read_message_id)
select p.conversation_id, p.actor_id,
       (select m.message_id from messaging.messages m where m.conversation_id = p.conversation_id
        order by m.created_at desc, m.message_id desc offset 3 limit 1)
from messaging.participants p where p.actor_id = actors.actor_of(:'v_id');
select * from pg_temp.measure('list_conversations (read up to 3 unread)', :'v_id',
  'select * from api.list_conversations()');

-- Photo records (api.media_view) for fifty ids, the most the app asks for at once: every
-- member with a profile photo, every other public post with one of its own.
create temp table seed_photos as
select 'avatar' as purpose, gen_random_uuid() as media_id, m.account_id, m.actor_id,
       null::uuid as post_id, m.i::bigint as n
from seed_members m
union all
select 'post', gen_random_uuid(), p.account_id, null, p.post_id, row_number() over (order by p.created_at desc)
from content.posts p where p.group_id is null and p.post_id::text < '8';
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
select s.media_id, s.account_id, s.purpose, case s.purpose when 'post' then 'posts' else 'media' end,
       s.account_id::text || '/' || s.media_id::text, 1080, 720, 100000
from seed_photos s;
insert into actors.member_profiles (actor_id, avatar_media_id)
select s.actor_id, s.media_id from seed_photos s where s.purpose = 'avatar'
on conflict (actor_id) do update set avatar_media_id = excluded.avatar_media_id;
update content.posts p set photo_media_ids = array[s.media_id]
from seed_photos s where s.post_id = p.post_id;
-- As autovacuum leaves it: the index's pending list merged.
select gin_clean_pending_list('content.posts_photos') as merged \gset
analyze media.media; analyze actors.member_profiles; analyze content.posts;
select count(*) as photos from media.media \gset
select string_agg(quote_literal(media_id), ',') filter (where purpose = 'avatar') as avatar_ids,
       string_agg(quote_literal(media_id), ',') filter (where purpose = 'post') as post_ids
from seed_photos where n between 1 and 50 \gset
\echo seeded :photos photos
select * from pg_temp.measure('media_view, 50 profile photos', :'v_id',
  format('select * from api.media_view where media_id in (%s)', :'avatar_ids'))
union all
select * from pg_temp.measure('media_view, 50 post photos', :'v_id',
  format('select * from api.media_view where media_id in (%s)', :'post_ids'));

rollback;
