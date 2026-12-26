-- 0100: a moderator whom one member in ten blocks reads a timeline page and a post's
-- comments through indexes, as 102 checks for other members, and sees all of both.
begin;
select plan(3);

\set n_members 200
\set n_posts 4000
\set n_groups 20
\set n_comments 10000
\set n_convs 2
\set viewer_convs 1
\set msgs_per_conv 1
\i scripts/db/perf-seed.sql

select tests.make_member() as id \gset mod_
insert into identity.roles (account_id, role) values (:'mod_id', 'moderator');
insert into graph.blocks (blocker_actor_id, blocked_actor_id)
select m.actor_id, actors.actor_of(:'mod_id') from seed_members m where m.i % 10 = 1;

-- Rows of `sql` for the account, and sequential scans of posts and comments meanwhile.
create function pg_temp.reads(account uuid, sql text) returns text
language plpgsql as $$
declare
  scans bigint := pg_stat_get_xact_numscans('content.posts'::regclass)
    + pg_stat_get_xact_numscans('content.comments'::regclass);
  n integer;
begin
  perform tests.set_member(account);
  execute format('select count(*) from (%s) q', sql) into n;
  perform tests.reset_role();
  return format('%s rows, %s scans', n, pg_stat_get_xact_numscans('content.posts'::regclass)
    + pg_stat_get_xact_numscans('content.comments'::regclass) - scans);
end $$;

select is(pg_temp.reads(:'mod_id', 'select * from api.get_timeline(''everyone'')'),
  '20 rows, 0 scans', 'the moderator''s timeline fills a page with no sequential scan');
-- The hot post is by a member who blocks the moderator.
select is(pg_temp.reads(:'mod_id', format('select * from api.list_comments(%L)', :'hot_post')),
  '30 rows, 0 scans', 'so do the comments on a post by someone who blocks them');

-- The same newest posts as for a member nobody blocks.
create function pg_temp.newest(account uuid) returns text
language plpgsql as $$
declare
  ids text;
begin
  perform tests.set_member(account);
  select string_agg(t.post_id::text, ',' order by t.created_at desc, t.post_id desc) into ids
  from api.get_timeline('everyone') t;
  perform tests.reset_role();
  return ids;
end $$;
select tests.make_member() as id \gset other_
select is(pg_temp.newest(:'mod_id'), pg_temp.newest(:'other_id'),
  'the moderator''s timeline has the same posts as anyone''s');

select * from finish();
rollback;
