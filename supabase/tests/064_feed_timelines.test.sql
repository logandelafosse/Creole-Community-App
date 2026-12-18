-- K50: timelines (everyone, following, group, actor), the source cap, the cursor
-- and the feed item.
begin;
select plan(58);

create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- Labels for posts, so a timeline reads as a list of names.
create temp table names (post_id uuid primary key, label text not null);

-- A page's post ids, newest first, as text; or the error.
create function pg_temp.ids(account uuid, kind text, id uuid default null, cur text default null)
returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(array_agg(t.post_id order by t.ordinality), ''{}'')::text
     from api.get_timeline(%L, %L, %L) with ordinality t', kind, id, cur))
$$;

-- The labels of a page, newest first, or the error.
create function pg_temp.tl(account uuid, kind text, id uuid default null, cur text default null)
returns text
language plpgsql as $$
declare
  r text := pg_temp.ids(account, kind, id, cur);
begin
  if r !~ '^[{]' then
    return r;
  end if;
  return (select coalesce(string_agg(coalesce(n.label, '?'), ',' order by u.ord), '')
          from unnest(r::uuid[]) with ordinality u(post_id, ord)
          left join names n on n.post_id = u.post_id);
end $$;

-- The cursor on the last row of a page (null when the page is the last).
create function pg_temp.cur(account uuid, kind text, id uuid default null, cur text default null)
returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select t.next_cursor from api.get_timeline(%L, %L, %L) with ordinality t
     order by t.ordinality desc limit 1', kind, id, cur))
$$;

-- How many rows of a page carry a cursor.
create function pg_temp.cursors(account uuid, kind text, id uuid default null, cur text default null)
returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select count(t.next_cursor)::text from api.get_timeline(%L, %L, %L) t', kind, id, cur))
$$;

-- A cursor that stands just after the labelled post.
create function pg_temp.after(label text) returns text
language sql as $$
  select feed.encode_cursor(p.created_at, p.post_id)
  from names n join content.posts p on p.post_id = n.post_id where n.label = after.label
$$;

-- A post with a label and a time, written straight to the table.
create function pg_temp.mk(
  label text, author uuid, at timestamptz, grp uuid default null, st text default 'published'
) returns uuid
language sql as $$
  with p as (
    insert into content.posts (author_actor_id, account_id, text, group_id, content_language,
                               state, created_at)
    select author, a.account_id, 'post ' || label, grp, 'en', st, at
    from actors.actors a where a.actor_id = author
    returning post_id)
  insert into names (post_id, label) select post_id, label from p returning post_id
$$;

-- A source page's subject post (an article unless said otherwise) at a time.
create function pg_temp.src(label text, page uuid, at timestamptz, kind text default 'article')
returns uuid
language plpgsql as $$
declare
  id uuid := content.publish_subject_post(page, kind, gen_random_uuid(), '{}', 'en');
begin
  update content.posts set created_at = at where post_id = id;
  insert into names values (id, label);
  return id;
end $$;

-- People: viewer, followed author, other author, someone the viewer blocks,
-- a reader with no follows or groups, an account still at the gate.
select tests.make_member() as id \gset v_
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset o_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset r_
select tests.make_account() as id \gset gate_
select actors.actor_of(:'v_id') as id \gset va_
select actors.actor_of(:'a_id') as id \gset aa_
select actors.actor_of(:'o_id') as id \gset oa_
select actors.actor_of(:'b_id') as id \gset ba_
update actors.member_profiles set display_name = 'Ada' where actor_id = :'aa_id';
insert into graph.follows (follower_actor_id, followee_actor_id) values (:'va_id', :'aa_id');
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'va_id', :'ba_id');

insert into groups.groups (name, visibility, join_policy)
values ('Night Owls', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.groups (name, visibility, join_policy)
values ('Open Porch', 'public', 'open') returning group_id as id \gset pub_
insert into groups.memberships (group_id, actor_id, role) values
  (:'priv_id', :'aa_id', 'owner'), (:'priv_id', :'va_id', 'member'), (:'pub_id', :'oa_id', 'owner');

select actors.upsert_organization('test', 'src1', 'Source One') as id \gset page_
select sources.register_source('test_src1', :'page_id', 'rss', '{"content_language": "en"}');

-- Times on 10 December (UTC) unless said otherwise.
select pg_temp.mk('a1', :'aa_id', '2026-12-10 11:00Z');
select pg_temp.mk('hidden', :'aa_id', '2026-12-10 10:45Z') as id \gset hidden_
insert into moderation.hidden_subjects (subject_type, subject_id) values ('post', :'hidden_id');
select pg_temp.mk('b1', :'ba_id', '2026-12-10 10:30Z');
select pg_temp.mk('held', :'aa_id', '2026-12-10 10:15Z', null, 'held');
select pg_temp.mk('o1', :'oa_id', '2026-12-10 10:00Z');
select pg_temp.mk('priv', :'aa_id', '2026-12-10 09:00Z', :'priv_id');
select pg_temp.mk('pub', :'oa_id', '2026-12-10 08:00Z', :'pub_id');
select pg_temp.mk('v1', :'va_id', '2026-12-10 07:00Z');
select pg_temp.src('s1', :'page_id', '2026-12-10 04:00Z');
select pg_temp.src('s2', :'page_id', '2026-12-10 05:00Z');
select pg_temp.src('s3', :'page_id', '2026-12-10 06:00Z');
select pg_temp.src('s4', :'page_id', '2026-12-11 01:00Z');

-- Configuration --------------------------------------------------------------------
select is(kernel.config('feed.source_daily_cap'), '3'::jsonb,
  'the source cap is a kernel.config row with the interim value 3');
update kernel.config set value = '2' where key = 'feed.source_daily_cap';

-- Everyone ------------------------------------------------------------------------
select is(pg_temp.tl(:'v_id', 'everyone'), 's4,a1,o1,pub,v1,s2,s1',
  'everyone: public posts and public-group posts, newest first; no private group even for a '
  'member, nothing hidden, blocked or held, and at most 2 source posts a day');
select is(pg_temp.tl(:'a_id', 'everyone'), 's4,a1,b1,o1,pub,v1,s2,s1',
  'a held post stays out of everyone even for its author, and a private-group post even for its owner');
select is(pg_temp.tl(:'v_id', 'actor', :'page_id'), 's4,s3,s2,s1',
  'the third source post of a day is still on the source''s own page');
update kernel.config set value = '1' where key = 'feed.source_daily_cap';
select is(pg_temp.tl(:'v_id', 'everyone'), 's4,a1,o1,pub,v1,s1',
  'the cap counts per UTC day: the next day starts again, and the earliest posts of a day stay');
update kernel.config set value = '0' where key = 'feed.source_daily_cap';
select is(pg_temp.tl(:'v_id', 'everyone'), 's4,a1,o1,pub,v1,s3,s2,s1', 'a cap of 0 is no cap');
update kernel.config set value = '2' where key = 'feed.source_daily_cap';
update groups.groups set visibility = 'private' where group_id = :'pub_id';
select is(pg_temp.tl(:'v_id', 'everyone'), 's4,a1,o1,v1,s2,s1',
  'a group that turns private leaves everyone at once');
update groups.groups set visibility = 'public' where group_id = :'pub_id';

-- Following -------------------------------------------------------------------------
select is(pg_temp.tl(:'v_id', 'following'), 'a1,priv,v1',
  'following: actors I follow, groups I joined and my own posts; nothing hidden');
select is(pg_temp.tl(:'a_id', 'following'), 'a1,held,priv',
  'following shows my own held post to me, and my group''s posts');
select is(pg_temp.tl(:'r_id', 'following'), '', 'no follows and no groups: an empty page');
insert into graph.follows (follower_actor_id, followee_actor_id) values (:'va_id', :'page_id');
select is(pg_temp.tl(:'v_id', 'following'), 's4,a1,priv,v1,s3,s2,s1',
  'following a source shows all its posts: the cap is for everyone only');
select pg_temp.mk('vg', :'va_id', '2026-12-10 07:30Z', :'priv_id') as id \gset vg_
insert into groups.memberships (group_id, actor_id, role) values (:'pub_id', :'va_id', 'member');
select is(pg_temp.tl(:'v_id', 'following'), 's4,a1,priv,pub,vg,v1,s3,s2,s1',
  'my own post in a group I joined shows once, and a group I join brings its posts');
delete from groups.memberships where group_id = :'pub_id' and actor_id = :'va_id';
select is(pg_temp.tl(:'v_id', 'following'), 's4,a1,priv,vg,v1,s3,s2,s1',
  'and leaving it takes them out again');
delete from content.posts where post_id = :'vg_id';
-- Past 30 followed actors and groups, following walks posts_published instead.
create temp table quiet as select tests.make_member() as id from generate_series(1, 30);
insert into graph.follows (follower_actor_id, followee_actor_id)
select :'va_id', actors.actor_of(id) from quiet;
select is(pg_temp.tl(:'v_id', 'following'), 's4,a1,priv,v1,s3,s2,s1', 'past 30 sources, the same page');
delete from graph.follows
where follower_actor_id = :'va_id' and followee_actor_id not in (:'aa_id', :'page_id');

-- Group and actor --------------------------------------------------------------------
select is(pg_temp.tl(:'v_id', 'group', :'priv_id'), 'priv', 'a member reads a private group');
select is(pg_temp.tl(:'v_id', 'group', :'pub_id'), 'pub', 'anyone reads a public group');
select is(pg_temp.tl(:'o_id', 'group', :'priv_id'), 'kv:private_group',
  'a non-member is told the group is private');
select is(pg_temp.tl(:'v_id', 'group', gen_random_uuid()), 'kv:not_found', 'an unknown group');
select is(pg_temp.tl(:'a_id', 'actor', :'aa_id'), 'a1,held,priv',
  'my own page shows my held post to me');
select is(pg_temp.tl(:'o_id', 'actor', :'aa_id'), 'a1',
  'others see the actor''s posts they may see: no held, hidden or private-group posts');
select is(pg_temp.tl(:'v_id', 'actor', :'ba_id'), 'kv:not_found', 'an actor I block is not found');
select is(pg_temp.tl(:'b_id', 'actor', :'va_id'), 'kv:not_found', 'nor is an actor who blocks me');
select is(pg_temp.tl(:'v_id', 'actor', gen_random_uuid()), 'kv:not_found', 'an unknown actor');

-- The feed item -------------------------------------------------------------------------
insert into content.reactions (target_type, target_id, actor_id, kind)
select 'post', post_id, :'va_id', 'like' from names where label = 'a1';
insert into content.comments (post_id, author_actor_id, account_id, text)
select post_id, :'oa_id', :'o_id', 'Nice' from names where label = 'a1';
select is(
  pg_temp.as_account(:'v_id',
    'select row(author_actor_id, author_kind, author_name, comment_count, reaction_counts,
                my_reaction, mine, state)::text
     from api.get_timeline(''following'') where text = ''post a1'''),
  row(:'aa_id'::uuid, 'member', 'Ada', 1, '{"like": 1}'::jsonb, 'like', false, 'published')::text,
  'an item carries its author, counts and my reaction');
select is(
  pg_temp.as_account(:'v_id',
    'select row(author_kind, author_name, subject_type, mine)::text
     from api.get_timeline(''actor'', ' || quote_literal(:'page_id') || ') limit 1'),
  row('page', 'Source One', 'article', false)::text, 'a page''s item names the page');

-- The cursor ----------------------------------------------------------------------------
select is(pg_temp.cursors(:'v_id', 'everyone'), '0', 'a short page carries no cursor');
select is(pg_temp.tl(:'v_id', 'everyone', null, pg_temp.after('o1')), 'pub,v1,s2,s1',
  'a cursor carries on after its post');
select is(pg_temp.tl(:'v_id', 'everyone', null, pg_temp.after('v1')), 's2,s1',
  'the cap holds through a cursor: the third source post of a day stays out');
update kernel.config set value = '1' where key = 'feed.source_daily_cap';
select is(pg_temp.tl(:'v_id', 'everyone', null, pg_temp.after('s2')), 's1',
  'and a page that starts after the capped posts still shows the earliest');
update kernel.config set value = '2' where key = 'feed.source_daily_cap';

-- A hidden profile in an item ---------------------------------------------------------
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
select m, :'a_id', 'avatar', 'media', :'a_id' || '/' || m, 1, 1, 1 from gen_random_uuid() m
returning media_id as id \gset avatar_
update actors.member_profiles set avatar_media_id = :'avatar_id' where actor_id = :'aa_id';
create function pg_temp.author(account uuid, kind text, label text, id uuid default null)
returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select row(t.author_actor_id, t.author_name, t.author_avatar_media_id is not null,
                t.author_hidden)::text
     from api.get_timeline(%L, %L) t where t.text = %L or t.subject_id is not null and %L = ''page''',
    kind, id, 'post ' || label, label))
$$;
select is(pg_temp.author(:'v_id', 'following', 'a1'),
  row(:'aa_id'::uuid, 'Ada', true, false)::text,
  'an item carries its author''s name and picture, not hidden');
select is(pg_temp.author(:'v_id', 'everyone', 'o1'),
  row(:'oa_id'::uuid, null::text, false, false)::text,
  'a member who set no name has no name and is not hidden');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'aa_id');
select is(pg_temp.author(:'v_id', 'following', 'a1'),
  row(:'aa_id'::uuid, null::text, false, true)::text,
  'a hidden profile''s name and picture stay out of its items and it reads as hidden');
select is(pg_temp.author(:'a_id', 'actor', 'a1', :'aa_id'),
  row(:'aa_id'::uuid, 'Ada', true, false)::text,
  'but not for its own account, as actor_view shows it');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'page_id');
select is(pg_temp.author(:'v_id', 'actor', 'page', :'page_id'),
  row(:'page_id'::uuid, null::text, false, true)::text, 'and so does a hidden page''s name');
insert into actors.page_roles (page_actor_id, account_id) values (:'page_id', :'o_id');
select is(pg_temp.author(:'o_id', 'actor', 'page', :'page_id'),
  row(:'page_id'::uuid, 'Source One', false, false)::text, 'but not for a manager of the page');
delete from actors.page_roles where page_actor_id = :'page_id';
delete from moderation.hidden_subjects where subject_type = 'profile';
update actors.member_profiles set avatar_media_id = null where actor_id = :'aa_id';

-- The cap is for news articles ----------------------------------------------------------
select pg_temp.src('e1', :'page_id', '2026-12-10 06:10Z', 'event');
select pg_temp.src('e2', :'page_id', '2026-12-10 06:20Z', 'event');
select pg_temp.src('e3', :'page_id', '2026-12-10 06:30Z', 'event');
select is(pg_temp.tl(:'v_id', 'everyone'), 's4,a1,o1,pub,v1,e3,e2,e1,s2,s1',
  'a page''s events are not capped and leave its articles'' cap as it was');
delete from content.posts where post_id in (select post_id from names where label like 'e_');

-- What leaves the timelines ---------------------------------------------------------------
select identity.advance(:'o_id', 'request_deletion');
select is(pg_temp.tl(:'v_id', 'everyone'), 's4,a1,v1,s2,s1',
  'an author whose account is pending deletion (inactive actor) leaves everyone');
select identity.advance(:'o_id', 'cancel_deletion');
select is(pg_temp.tl(:'v_id', 'everyone'), 's4,a1,o1,pub,v1,s2,s1', 'and comes back when it is active');
update content.posts set state = 'deleted', deleted_at = now()
where post_id in (select post_id from names where label = 'a1');
select is(array[pg_temp.tl(:'v_id', 'everyone'), pg_temp.tl(:'v_id', 'following')],
  array['s4,o1,pub,v1,s2,s1', 's4,priv,v1,s3,s2,s1'], 'a deleted post leaves everyone and following');
update content.posts set state = 'published', deleted_at = null
where post_id in (select post_id from names where label = 'a1');
update groups.groups set state = 'deleted' where group_id = :'pub_id';
select is(pg_temp.tl(:'v_id', 'everyone'), 's4,a1,o1,v1,s2,s1',
  'a deleted public group''s posts leave everyone');
update groups.groups set state = 'active' where group_id = :'pub_id';
insert into graph.mutes (muter_actor_id, muted_actor_id) values (:'va_id', :'aa_id');
select is(
  array[pg_temp.tl(:'v_id', 'everyone'), pg_temp.tl(:'v_id', 'following'),
        pg_temp.tl(:'v_id', 'actor', :'aa_id')],
  array['s4,o1,pub,v1,s2,s1', 's4,v1,s3,s2,s1', ''],
  'a muted actor leaves everyone and following, and their page reads empty, not missing');
delete from graph.mutes;

-- A source post that goes frees its slot ----------------------------------------------------
insert into moderation.hidden_subjects (subject_type, subject_id)
select 'post', post_id from names where label = 's1';
select is(pg_temp.tl(:'v_id', 'everyone'), 's4,a1,o1,pub,v1,s3,s2',
  'a hidden source post no longer counts toward the cap');
delete from moderation.hidden_subjects where subject_type = 'post' and subject_id <> :'hidden_id';
update content.posts set state = 'deleted', deleted_at = now()
where post_id in (select post_id from names where label = 's2');
select is(pg_temp.tl(:'v_id', 'everyone'), 's4,a1,o1,pub,v1,s3,s1',
  'nor does a deleted one');
update content.posts set state = 'published', deleted_at = null
where post_id in (select post_id from names where label = 's2');

-- 25 older posts make two pages; posts written between the pages repeat nothing.
select pg_temp.mk('old' || i, :'oa_id', '2026-12-09 00:00Z'::timestamptz + i * interval '1 minute')
from generate_series(1, 25) i;
select pg_temp.ids(:'v_id', 'everyone') as ids \gset page1_
select pg_temp.cur(:'v_id', 'everyone') as c \gset page1_
select pg_temp.mk('new' || i, :'oa_id', now() + i * interval '1 second') from generate_series(1, 3) i;
select pg_temp.ids(:'v_id', 'everyone', null, :'page1_c') as ids \gset page2_
select is(cardinality(:'page1_ids'::uuid[]), 20, 'a page holds 20 items');
select is(cardinality(:'page2_ids'::uuid[]), 32 - 20, 'the second page holds the rest');
select is(pg_temp.cursors(:'v_id', 'everyone'), '1', 'only the last row of a full page has a cursor');
select is(pg_temp.cur(:'v_id', 'everyone', null, :'page1_c'), null,
  'the last page has no cursor');
select ok(not (:'page1_ids'::uuid[] && :'page2_ids'::uuid[]),
  'no item repeats across pages when new posts arrive in between');
select ok(
  not exists (select from names where post_id = any(:'page2_ids'::uuid[]) and label like 'new%'),
  'new posts wait for a refresh');

-- Posts at one time across a page boundary -------------------------------------------------
select tests.make_member() as id \gset t_
select actors.actor_of(:'t_id') as id \gset ta_
insert into graph.follows (follower_actor_id, followee_actor_id)
select actors.actor_of(:'r_id'), :'ta_id';
select pg_temp.mk('tie' || i, :'ta_id', '2026-12-05 12:00Z') from generate_series(1, 25) i;
select pg_temp.ids(:'r_id', 'following') as ids \gset tie1_
select pg_temp.cur(:'r_id', 'following') as c \gset tie1_
select pg_temp.ids(:'r_id', 'following', null, :'tie1_c') as ids \gset tie2_
select is(array[cardinality(:'tie1_ids'::uuid[]), cardinality(:'tie2_ids'::uuid[])], array[20, 5],
  '25 posts written at the same moment make a page of 20 and a page of 5');
select ok(
  not (:'tie1_ids'::uuid[] && :'tie2_ids'::uuid[])
  and (select count(distinct x) from unnest(:'tie1_ids'::uuid[] || :'tie2_ids'::uuid[]) x) = 25,
  'no post repeats and none is skipped at the boundary');
delete from content.posts
where post_id in (select post_id from names where label in ('tie1', 'tie2', 'tie3', 'tie4', 'tie5'));
select is(array[pg_temp.cursors(:'r_id', 'following'), pg_temp.ids(:'r_id', 'following')],
  array['0', (select array_agg(post_id order by post_id desc)::text from names
              where label like 'tie%' and post_id in (select post_id from content.posts))],
  'exactly 20 posts make one page with no cursor');

-- Counts on an item -------------------------------------------------------------------------
select actors.actor_of(:'r_id') as id \gset ra_
insert into content.reactions (target_type, target_id, actor_id, kind)
select 'post', post_id, x.actor, x.kind from names,
  (values (:'ba_id'::uuid, 'love'), (:'ra_id'::uuid, 'wow'), (:'oa_id'::uuid, 'sad')) x (actor, kind)
where label = 'a1';
insert into content.comments (post_id, author_actor_id, account_id, text)
select post_id, :'ba_id', :'b_id', 'Blocked' from names where label = 'a1';
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'ra_id');
select is(
  pg_temp.as_account(:'v_id',
    'select row(comment_count, reaction_counts)::text
     from api.get_timeline(''following'') where text = ''post a1'''),
  row(1, '{"like": 1, "sad": 1}'::jsonb)::text,
  'item counts leave out reactions and comments from blocked actors and hidden profiles');

-- Refusals --------------------------------------------------------------------------------
select is(
  array[pg_temp.tl(:'v_id', 'trending'), pg_temp.tl(:'v_id', null),
        pg_temp.tl(:'v_id', 'everyone', :'pub_id'), pg_temp.tl(:'v_id', 'group'),
        pg_temp.tl(:'v_id', 'actor')],
  array['kv:invalid', 'kv:invalid', 'kv:invalid', 'kv:invalid', 'kv:invalid'],
  'an unknown kind, an id where none belongs, or a missing id is refused');
select is(
  array[pg_temp.tl(:'v_id', 'everyone', null, 'not a cursor!'),
        pg_temp.tl(:'v_id', 'everyone', null, translate(encode(convert_to('hello', 'UTF8'), 'base64'), '=', '')),
        pg_temp.tl(:'v_id', 'everyone', null,
          translate(encode(convert_to('2026-12-10T10:00:00.000000/nope', 'UTF8'), 'base64'), E'+/=\n', '-_')),
        pg_temp.tl(:'v_id', 'everyone', null, '')],
  array['kv:invalid', 'kv:invalid', 'kv:invalid', 'kv:invalid'],
  'a malformed cursor is refused');
select is(pg_temp.tl(:'gate_id', 'everyone'), 'kv:not_active',
  'an account still at the gate is refused');
select ok(
  not has_function_privilege('anon', 'api.get_timeline(text, uuid, text)', 'execute')
  and not has_function_privilege('public', 'api.get_timeline(text, uuid, text)', 'execute')
  and has_function_privilege('authenticated', 'api.get_timeline(text, uuid, text)', 'execute'),
  'only signed-in members may call get_timeline');
select ok(
  not exists (
    select from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'feed'
           or p.oid in ('graph.followee_ids(uuid)'::regprocedure, 'groups.is_public(uuid)'::regprocedure))
      and (has_function_privilege('authenticated', p.oid, 'execute')
           or has_function_privilege('anon', p.oid, 'execute')
           or has_function_privilege('public', p.oid, 'execute')))
  and not has_schema_privilege('authenticated', 'feed', 'usage'),
  'members, visitors and public reach the feed module only through api.get_timeline');

select * from finish();
rollback;
