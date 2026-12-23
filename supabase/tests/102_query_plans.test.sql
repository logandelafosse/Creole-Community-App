-- K102: a post's comments, the conversation list and a conversation's messages
-- read through indexes at volume: no sequential scan of posts, comments or
-- messages. Checked from this transaction's table and index statistics, as 065
-- does for the timelines (065 covers get_timeline at 100,000 posts).
-- scripts/db/perf-baseline.sql runs the same seed at launch size and prints
-- time and buffers per call.
begin;
select plan(8);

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

select * from finish();
rollback;
