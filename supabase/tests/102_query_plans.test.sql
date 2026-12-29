-- K102: a post's comments, the conversation list and a conversation's messages
-- read through indexes at volume: no sequential scan of posts, comments or
-- messages. Checked from this transaction's table and index statistics, as 065
-- does for the timelines (065 covers get_timeline at 100,000 posts).
-- scripts/db/perf-baseline.sql runs the same seed at launch size and prints
-- time and buffers per call.
begin;
select plan(12);

\set n_members 200
\set n_posts 4000
\set n_groups 20
\set n_comments 20000
\set n_convs 90
\set viewer_convs 40
\set msgs_per_conv 60
\i scripts/db/perf-seed.sql

select is((select count(*)::integer from content.comments where post_id = :'hot_post'), 4000,
  'seeded: 4,000 comments on one post');

-- The viewer has read each conversation up to its third newest message.
insert into messaging.read_cursors (conversation_id, actor_id, last_read_message_id)
select p.conversation_id, p.actor_id,
       (select m.message_id from messaging.messages m where m.conversation_id = p.conversation_id
        order by m.created_at desc, m.message_id desc offset 3 limit 1)
from messaging.participants p where p.actor_id = actors.actor_of(:'v_id');

-- Scans of each relation in `rels` while `account` runs `sql`.
create function pg_temp.reads(account uuid, sql text) returns jsonb
language plpgsql as $$
declare
  rels regclass[] := array['content.posts', 'content.comments', 'messaging.messages',
    'content.comments_post', 'messaging.messages_conversation'];
  b bigint[];
  a bigint[];
  n integer;
  f0 bigint := pg_stat_get_xact_tuples_fetched('messaging.messages'::regclass);
begin
  b := array(select pg_stat_get_xact_numscans(r) from unnest(rels) r);
  perform tests.set_member(account);
  execute format('select count(*) from (%s) q', sql) into n;
  perform tests.reset_role();
  a := array(select pg_stat_get_xact_numscans(r) from unnest(rels) r);
  return jsonb_build_object('rows', n, 'posts_seq', a[1] - b[1], 'comments_seq', a[2] - b[2],
    'messages_seq', a[3] - b[3], 'comments_post', a[4] - b[4], 'messages_conversation', a[5] - b[5],
    'messages_fetched', pg_stat_get_xact_tuples_fetched('messaging.messages'::regclass) - f0);
end $$;

select pg_temp.reads(:'v_id', format('select * from api.list_comments(%L)', :'hot_post')) as r \gset c1_
select pg_temp.reads(:'v_id', format(
  'select * from api.list_comments(%L, %L, %L, 100)', :'hot_post', '2026-12-17 03:00Z', gen_random_uuid()))
  as r \gset c2_
select pg_temp.reads(:'v_id', 'select * from api.list_conversations()') as r \gset l1_
select pg_temp.reads(:'v_id', format('select * from api.list_messages(%L)', :'conv_id')) as r \gset m1_
select pg_temp.reads(:'v_id', format(
  'select * from api.list_messages(%L, %L, %L)', :'conv_id', '2026-12-01 01:00Z', gen_random_uuid()))
  as r \gset m2_

select ok(:'c1_r'::jsonb @> '{"rows": 30, "posts_seq": 0, "comments_seq": 0}'
          and :'c2_r'::jsonb @> '{"rows": 100, "posts_seq": 0, "comments_seq": 0}',
  'a post''s comments fill a page with no sequential scan of posts or comments, from a cursor too');
select ok((:'c1_r'::jsonb ->> 'comments_post')::int >= 1 and (:'c2_r'::jsonb ->> 'comments_post')::int >= 1,
  'and read through comments_post');
select ok(:'l1_r'::jsonb @> '{"rows": 20, "messages_seq": 0}',
  'the conversation list fills a page with no sequential scan of messages');
select ok((:'l1_r'::jsonb ->> 'messages_conversation')::int >= 20,
  'and reads each conversation''s messages through messages_conversation');
select ok((:'l1_r'::jsonb ->> 'messages_fetched')::int < 400,
  'and counts unread from the read position on, not every message of a page''s conversations (#172)');
select ok(:'m1_r'::jsonb @> '{"rows": 30, "messages_seq": 0}'
          and :'m2_r'::jsonb @> '{"rows": 30, "messages_seq": 0}',
  'a conversation''s messages fill a page with no sequential scan, from a cursor too');
select ok((:'m1_r'::jsonb ->> 'messages_conversation')::int >= 1
          and (:'m2_r'::jsonb ->> 'messages_conversation')::int >= 1,
  'and read through messages_conversation');

-- The list of whom I mute (0097): 10,000 mutes, of which the viewer made 99.
insert into graph.mutes (muter_actor_id, muted_actor_id, created_at)
select a.actor_id, b.actor_id, '2026-12-01'::timestamptz + b.n * interval '1 minute'
from (select actor_id, row_number() over (order by actor_id) as n from actors.actors) a
join (select actor_id, row_number() over (order by actor_id) as n from actors.actors) b
  on b.actor_id <> a.actor_id
where a.n <= 100 or a.actor_id = actors.actor_of(:'v_id')
order by b.n, a.n
limit 10000;
analyze graph.mutes;

create function pg_temp.mute_reads(account uuid, sql text) returns jsonb
language plpgsql as $$
declare
  n integer;
  seq bigint := pg_stat_get_xact_numscans('graph.mutes'::regclass);
  idx bigint := pg_stat_get_xact_numscans('graph.mutes_recent'::regclass);
begin
  perform tests.set_member(account);
  execute format('select count(*) from (%s) q', sql) into n;
  perform tests.reset_role();
  return jsonb_build_object('rows', n,
    'seq', pg_stat_get_xact_numscans('graph.mutes'::regclass) - seq,
    'recent', pg_stat_get_xact_numscans('graph.mutes_recent'::regclass) - idx);
end $$;

select is(pg_temp.mute_reads(:'v_id', 'select * from api.my_muted()'),
  '{"rows": 30, "seq": 0, "recent": 1}', 'the list of whom I mute reads one page through mutes_recent');
select is(pg_temp.mute_reads(:'v_id', format('select * from api.my_muted(%L, %L, 10)',
    '2026-12-01 00:40Z', gen_random_uuid())),
  '{"rows": 10, "seq": 0, "recent": 1}', 'and the next one from its cursor');

-- Find people (0167): 5,000 members on the list, read a page at a time in the index's order.
insert into actors.actors (actor_id, kind)
select ('00000000-0000-4000-9000-' || lpad(i::text, 12, '0'))::uuid, 'page'
from generate_series(1, 5000) i;
insert into actors.member_profiles (actor_id, display_name, professions)
select ('00000000-0000-4000-9000-' || lpad(i::text, 12, '0'))::uuid, 'Person ' || i, array['cook']
from generate_series(1, 5000) i;
analyze actors.actors, actors.member_profiles;

create function pg_temp.people_reads(account uuid, sql text) returns jsonb
language plpgsql as $$
declare
  n integer;
  seq bigint := pg_stat_get_xact_numscans('actors.member_profiles'::regclass);
  idx bigint := pg_stat_get_xact_numscans('actors.member_profiles_people'::regclass);
begin
  perform tests.set_member(account);
  execute format('select count(*) from (%s) q', sql) into n;
  perform tests.reset_role();
  return jsonb_build_object('rows', n,
    'seq', pg_stat_get_xact_numscans('actors.member_profiles'::regclass) - seq,
    'people', pg_stat_get_xact_numscans('actors.member_profiles_people'::regclass) - idx);
end $$;

select is(pg_temp.people_reads(:'v_id', 'select * from api.list_people(''cook'')'),
  '{"rows": 30, "seq": 0, "people": 1}', 'Find people reads a page through member_profiles_people');
select tests.as_account(:'v_id', 'select max(next_cursor) from api.list_people(''cook'')') as cursor \gset
select is(pg_temp.people_reads(:'v_id', format('select * from api.list_people(''cook'', cursor => %L)', :'cursor')),
  '{"rows": 30, "seq": 0, "people": 1}', 'and the next one from its cursor');

select * from finish();
rollback;
