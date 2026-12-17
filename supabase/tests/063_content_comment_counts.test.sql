-- K50: content.visible_comment_count counts the comments comment_visible_to shows,
-- checking the post once, and content.post_counts uses it.
begin;
select plan(6);

-- A viewer, a post author, a third member, someone the viewer blocks, a member
-- whose profile gets hidden, and one whose account is pending deletion.
select tests.make_member() as id \gset v_
select tests.make_member() as id \gset o_
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset r_
select tests.make_member() as id \gset d_
select actors.actor_of(:'v_id') as id \gset va_
select actors.actor_of(:'o_id') as id \gset oa_
select actors.actor_of(:'a_id') as id \gset aa_
select actors.actor_of(:'b_id') as id \gset ba_
select actors.actor_of(:'r_id') as id \gset ra_
select actors.actor_of(:'d_id') as id \gset da_
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'va_id', :'ba_id');
insert into graph.mutes (muter_actor_id, muted_actor_id) values (:'aa_id', :'ba_id');
insert into groups.groups (name, visibility, join_policy)
values ('Night Owls', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.memberships (group_id, actor_id, role) values
  (:'priv_id', :'aa_id', 'owner'), (:'priv_id', :'va_id', 'member');

create temp table names (post_id uuid primary key, label text not null);
create function pg_temp.mk(label text, author uuid, grp uuid default null, st text default 'published')
returns uuid
language sql as $$
  with p as (
    insert into content.posts (author_actor_id, account_id, text, group_id, content_language, state)
    select author, a.account_id, 'post ' || label, grp, 'en', st
    from actors.actors a where a.actor_id = author
    returning post_id)
  insert into names (post_id, label) select post_id, label from p returning post_id
$$;
select pg_temp.mk('open', :'oa_id') as id \gset open_
select pg_temp.mk('priv', :'aa_id', :'priv_id');
select pg_temp.mk('held', :'aa_id', null, 'held');
select pg_temp.mk('hidden', :'aa_id') as id \gset hp_
insert into moderation.hidden_subjects (subject_type, subject_id) values ('post', :'hp_id');

-- On the open post: one comment of each kind the rule tells apart.
insert into content.comments (post_id, author_actor_id, account_id, text, state, deleted_at)
select :'open_id', x.actor, a.account_id, 'c', x.state, case when x.state = 'deleted' then now() end
from (values (:'oa_id'::uuid, 'published'), (:'va_id'::uuid, 'held'), (:'oa_id'::uuid, 'held'),
             (:'aa_id'::uuid, 'deleted'), (:'ba_id'::uuid, 'published'),
             (:'da_id'::uuid, 'published'), (:'ra_id'::uuid, 'published')) x (actor, state)
join actors.actors a on a.actor_id = x.actor;
insert into content.comments (post_id, author_actor_id, account_id, text)
values (:'open_id', :'aa_id', :'a_id', 'hidden') returning comment_id as id \gset hc_
insert into moderation.hidden_subjects (subject_type, subject_id) values ('comment', :'hc_id');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'ra_id');
insert into content.comments (post_id, author_actor_id, account_id, text)
select post_id, :'aa_id', :'a_id', 'c' from names where label <> 'open';
select identity.advance(:'d_id', 'request_deletion');

-- For each post, by label: [content.post_counts, visible_comment_count,
-- comment_visible_to row by row], as `viewer` sees them.
create function pg_temp.counts(viewer uuid) returns int[][]
language plpgsql as $$
declare
  r int[][];
begin
  perform set_config('request.jwt.claims', json_build_object('sub', viewer)::text, true);
  perform set_config('request.jwt.claim.sub', viewer::text, true);
  select array_agg(array[
           coalesce((select c.comment_count from content.post_counts(viewer, n.post_id) c), 0),
           content.visible_comment_count(viewer, n.post_id),
           (select count(*)::integer from content.comments c
            where c.post_id = n.post_id and content.comment_visible_to(viewer, c))]
         order by n.label)
  into r from names n;
  perform tests.reset_role();
  return r;
end $$;

create temp table seen as
select v.o, v.viewer, pg_temp.counts(v.viewer) as c
from unnest(array[:'v_id', :'o_id', :'a_id', :'b_id']::uuid[]) with ordinality v (viewer, o);

select ok(
  (select bool_and(s.c[i][1] = s.c[i][3] and s.c[i][2] = s.c[i][3])
   from seen s, generate_subscripts(s.c, 1) i),
  'counts match comment_visible_to row by row for every post and viewer');
-- Labels in order: held, hidden, open, priv.
select is(
  (select array_agg(array[s.c[1][3], s.c[2][3], s.c[3][3], s.c[4][3]] order by s.o) from seen s),
  array[[0, 0, 2, 1], [0, 0, 3, 0], [1, 0, 1, 1], [0, 0, 2, 0]],
  'the fixture tells viewers apart: own held, blocked, muted, inactive, hidden comment and '
  'profile, and posts the viewer can''t see');

-- 100 comments on one post: the post is looked up a few times, not once per comment.
insert into content.comments (post_id, author_actor_id, account_id, text)
select :'open_id', a.actor_id, a.account_id, 'more'
from generate_series(1, 100) k
join actors.actors a on a.actor_id = (array[:'oa_id', :'aa_id']::uuid[])[k % 2 + 1];
select pg_stat_get_xact_numscans('content.posts_pkey'::regclass) as before \gset pkey_
select set_config('request.jwt.claims', json_build_object('sub', :'v_id')::text, true);
select set_config('request.jwt.claim.sub', :'v_id', true);
select c.comment_count as n from content.post_counts(:'v_id', :'open_id') c \gset count_
select tests.reset_role();
select is(:count_n, 102, 'post_counts counts the new comments');
select ok(pg_stat_get_xact_numscans('content.posts_pkey'::regclass) - :pkey_before < 5,
  'and looks the post up a few times for 102 comments');

-- The author checks run once per comment author whatever plan the join gets:
-- with hash, merge and index joins and materializing off, a nested loop over
-- actors must not re-run them for every actor and author pair. graph.mutes is
-- read once per hidden_between call (table and index scans together).
create function pg_temp.mute_reads() returns bigint
language sql as $$
  select pg_stat_get_xact_numscans('graph.mutes'::regclass)
    + (select sum(pg_stat_get_xact_numscans(i.indexrelid))::bigint
       from pg_index i where i.indrelid = 'graph.mutes'::regclass)
$$;
analyze actors.actors;
analyze content.comments;
select pg_temp.mute_reads() as before \gset mutes_
set local enable_hashjoin = off;
set local enable_mergejoin = off;
set local enable_indexscan = off;
set local enable_bitmapscan = off;
set local enable_material = off;
select set_config('request.jwt.claims', json_build_object('sub', :'v_id')::text, true);
select set_config('request.jwt.claim.sub', :'v_id', true);
select content.visible_comment_count(:'v_id', :'open_id') as n \gset forced_
select tests.reset_role();
reset enable_hashjoin;
reset enable_mergejoin;
reset enable_indexscan;
reset enable_bitmapscan;
reset enable_material;
select pg_temp.mute_reads() - :mutes_before as n \gset reads_
select ok(
  :forced_n = 102
  and :reads_n <= (select count(distinct author_actor_id) + 1
                   from content.comments where post_id = :'open_id'),
  'with only nested loops and no materializing, the author checks run once per comment author');

select ok(
  not has_function_privilege('authenticated', 'content.visible_comment_count(uuid, uuid)', 'execute')
  and not has_function_privilege('anon', 'content.visible_comment_count(uuid, uuid)', 'execute')
  and not has_function_privilege('public', 'content.visible_comment_count(uuid, uuid)', 'execute'),
  'only the server and definer code may count comments directly');

select * from finish();
rollback;
