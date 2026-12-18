-- K50: at 100,000 posts a timeline page reads through indexes, never a sequential
-- scan of posts; following walks the newest posts once when many actors are
-- followed and reads each source when few are; comment counts look each post up
-- a few times and check each comment author once. Checked from this transaction's
-- table and index statistics, which count what api.get_timeline really read.
begin;
select plan(12);

select tests.make_member() as id \gset v_
select actors.actor_of(:'v_id') as id \gset va_
select actors.upsert_organization('test', 'plan', 'Plan Source') as id \gset page_
select sources.register_source('test_plan', :'page_id', 'rss', '{"content_language": "en"}');
insert into groups.groups (name, visibility, join_policy)
values ('Plan Public', 'public', 'open') returning group_id as id \gset pub_
insert into groups.groups (name, visibility, join_policy)
values ('Plan Private', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.memberships (group_id, actor_id, role) values (:'priv_id', :'va_id', 'owner');

-- 20 authors the viewer follows a few of.
create temp table authors as
select i, tests.make_member() as account_id, null::uuid as actor_id from generate_series(0, 19) i;
update authors set actor_id = actors.actor_of(account_id);
insert into graph.follows (follower_actor_id, followee_actor_id)
select :'va_id', actor_id from authors where i < 3;

-- 100,000 posts over about 12 days: one in ten in the public group, one in ten
-- in the private group, one in fifty a source post, a few held.
insert into content.posts (author_actor_id, account_id, text, group_id, content_language, state,
                           subject_type, subject_id, created_at)
select case when s then :'page_id'::uuid else a.actor_id end,
       case when s then null else a.account_id end,
       'seed', case when s then null when g % 10 = 0 then :'pub_id'::uuid
                    when g % 10 = 1 then :'priv_id'::uuid end,
       'en', case when g % 97 = 0 and not s then 'held' else 'published' end,
       case when s then 'article' end, case when s then gen_random_uuid() end,
       '2026-12-17 00:00Z'::timestamptz - g * interval '10 seconds'
from generate_series(1, 100000) g
cross join lateral (select g % 50 = 0 as s) f
join authors a on a.i = g % 20;

-- 300 more followed actors with 20 posts each, spread over the same days.
create temp table fol as
select i, tests.make_member() as account_id, null::uuid as actor_id from generate_series(1, 300) i;
update fol set actor_id = actors.actor_of(account_id);
insert into graph.follows (follower_actor_id, followee_actor_id) select :'va_id', actor_id from fol;
insert into content.posts (author_actor_id, account_id, text, content_language, created_at)
select f.actor_id, f.account_id, 'followed', 'en',
       '2026-12-17 00:00Z'::timestamptz - (f.i * 20 + k) * interval '163 seconds'
from fol f cross join generate_series(1, 20) k;

-- The 20 newest posts, by a followed author, with 100 comments each by 100 members.
insert into content.posts (author_actor_id, account_id, text, content_language, created_at)
select a.actor_id, a.account_id, 'commented', 'en', '2026-12-17 01:00Z'::timestamptz + k * interval '1 minute'
from authors a cross join generate_series(1, 20) k where a.i = 0;
insert into content.comments (post_id, author_actor_id, account_id, text)
select p.post_id, f.actor_id, f.account_id, 'c'
from content.posts p cross join generate_series(1, 100) k join fol f on f.i = k
where p.text = 'commented';

-- Readers who follow little: one with no follows or groups, one who follows a
-- member whose 20 posts are among the oldest, and one who follows three busy
-- members (one posting only in the private group, one who doesn't, one muted).
select tests.make_member() as id \gset none_
select tests.make_member() as id \gset sparse_
insert into graph.follows (follower_actor_id, followee_actor_id)
select actors.actor_of(:'sparse_id'), actor_id from fol where i = 300;
select tests.make_member() as id \gset busy_
insert into graph.follows (follower_actor_id, followee_actor_id)
select actors.actor_of(:'busy_id'), actor_id from authors where i in (1, 2, 3);
insert into graph.mutes (muter_actor_id, muted_actor_id)
select actors.actor_of(:'busy_id'), actor_id from authors where i = 3;

set local default_statistics_target = 500;
analyze content.posts, content.comments, actors.actors, graph.follows, graph.blocks, graph.mutes,
  groups.groups, groups.memberships, moderation.hidden_subjects;

select is((select count(*)::integer from content.posts where text = 'seed'), 100000, 'seeded');

-- The cursor on the last row of a page, as `account` reads it.
create function pg_temp.as_cursor(account uuid, kind text) returns text
language plpgsql as $$
declare
  c text;
begin
  perform tests.set_member(account);
  select t.next_cursor into c from api.get_timeline(kind) with ordinality t
  order by t.ordinality desc limit 1;
  perform tests.reset_role();
  return c;
end $$;

-- Rows of posts fetched so far in this transaction, through any index or a bitmap.
create function pg_temp.fetched() returns bigint
language sql as $$
  select pg_stat_get_xact_tuples_fetched('content.posts'::regclass)
    + (select sum(pg_stat_get_xact_tuples_fetched(i.indexrelid))::bigint
       from pg_index i where i.indrelid = 'content.posts'::regclass)
$$;

-- What one page of a timeline reads: scans of each posts index, sequential
-- scans of posts and comments, rows fetched from posts, and scans of
-- graph.mutes (one per graph.hidden_between call).
create function pg_temp.reads(account uuid, kind text, id uuid default null, cur text default null)
returns jsonb
language plpgsql as $$
declare
  rels regclass[] := array['content.posts', 'content.posts_author', 'content.posts_group',
    'content.posts_published', 'content.posts_pkey', 'content.comments', 'graph.mutes',
    'graph.mutes_pkey'];
  b bigint[];
  a bigint[];
  n integer;
begin
  b := array(select pg_stat_get_xact_numscans(r) from unnest(rels) r) || pg_temp.fetched();
  perform tests.set_member(account);
  select count(*) into n from api.get_timeline(kind, id, cur);
  perform tests.reset_role();
  a := array(select pg_stat_get_xact_numscans(r) from unnest(rels) r) || pg_temp.fetched();
  return jsonb_build_object('rows', n, 'posts_seq', a[1] - b[1], 'author', a[2] - b[2],
    'group', a[3] - b[3], 'published', a[4] - b[4], 'pkey', a[5] - b[5],
    'comments_seq', a[6] - b[6], 'mutes', a[7] + a[8] - b[7] - b[8], 'fetched', a[9] - b[9]);
end $$;

-- Whether every read in `rs` meets `rule` (a jsonpath over one read).
create function pg_temp.all_reads(rs jsonb[], rule jsonpath) returns boolean
language sql as $$
  select bool_and(jsonb_path_exists(r, rule)) from unnest(rs) r
$$;

select pg_temp.reads(:'v_id', 'everyone') as r \gset everyone_
select pg_temp.reads(:'v_id', 'everyone', null, feed.encode_cursor('2026-12-10 00:00Z', gen_random_uuid()))
  as r \gset deep_
select pg_temp.reads(:'v_id', 'following') as r \gset following1_
select pg_temp.as_cursor(:'v_id', 'following') as c \gset following1_
select pg_temp.reads(:'v_id', 'following', null, :'following1_c') as r \gset following2_
select pg_temp.reads(:'v_id', 'following', null,
  feed.encode_cursor('2026-12-12 00:00Z', gen_random_uuid())) as r \gset following3_
select pg_temp.reads(:'none_id', 'following') as r \gset none_
select pg_temp.reads(:'sparse_id', 'following') as r \gset sparse_
select pg_temp.reads(:'busy_id', 'following') as r \gset busy1_
select pg_temp.reads(:'busy_id', 'following', null, feed.encode_cursor('2026-12-08 00:00Z', gen_random_uuid()))
  as r \gset busy2_
select pg_temp.reads(:'v_id', 'group', :'pub_id') as r \gset group_
select pg_temp.reads(:'v_id', 'actor', :'page_id', feed.encode_cursor('2026-12-12 00:00Z', gen_random_uuid()))
  as r \gset actor_

select ok(
  pg_temp.all_reads(array[:'everyone_r', :'deep_r', :'following1_r', :'following2_r',
                          :'following3_r', :'group_r', :'actor_r']::jsonb[],
                    '$ ? (@.rows == 20 && @.posts_seq == 0 && @.comments_seq == 0)'),
  'every timeline fills a page at this volume, deep pages too, with no sequential scan');
select ok(pg_temp.all_reads(array[:'everyone_r', :'deep_r']::jsonb[], '$ ? (@.published == 1)'),
  'everyone walks posts_published once, from a deep cursor too');
select ok(pg_temp.all_reads(array[:'deep_r']::jsonb[], '$ ? (@.author >= 1 && @.fetched < 1500)'),
  'the source cap counts through posts_author and a deep page fetches a bounded number of posts');
select ok(
  pg_temp.all_reads(array[:'following1_r', :'following2_r', :'following3_r']::jsonb[],
                    '$ ? (@.published == 1 && @.author <= 2 && @.group == 0)'),
  'following with 303 followed actors scans posts_published once, not posts_author per actor');
select ok(
  pg_temp.all_reads(array[:'following1_r', :'following2_r', :'following3_r']::jsonb[],
                    '$ ? (@.fetched < 1500)'),
  'a following page fetches a bounded number of posts');
select ok(pg_temp.all_reads(array[:'none_r', :'sparse_r']::jsonb[],
                            '$ ? (@.published == 0 && @.fetched < 200)')
          and (:'none_r'::jsonb ->> 'rows')::int = 0 and (:'sparse_r'::jsonb ->> 'rows')::int = 20,
  'following nothing, or one member whose posts are among the oldest, reads only those sources');
select ok(pg_temp.all_reads(array[:'busy1_r', :'busy2_r']::jsonb[],
                            '$ ? (@.rows == 20 && @.published == 0 && @.mutes < 300)'),
  'following busy members skips a muted one''s posts and private-group posts before visible_to');
select ok(pg_temp.all_reads(array[:'group_r']::jsonb[], '$ ? (@.group >= 1)'),
  'a group timeline uses posts_group');
select ok(pg_temp.all_reads(array[:'actor_r']::jsonb[], '$ ? (@.author >= 1)'),
  'an actor timeline uses posts_author');
select ok(pg_temp.all_reads(array[:'everyone_r', :'following1_r']::jsonb[],
                            '$ ? (@.pkey < 200 && @.mutes < 2500)'),
  'counting 2,000 comments by 100 authors a post looks each post up a few times, not once per '
  'comment, and checks each author once a post, not once per actor and author pair');

select tests.set_member(:'v_id');
select is(
  (select array_agg(comment_count order by created_at desc) from api.get_timeline('everyone')),
  array_fill(100, array[20]), 'each of them counts its 100 comments');
select tests.reset_role();

select * from finish();
rollback;
