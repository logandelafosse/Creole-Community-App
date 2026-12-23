-- K45: posts, visible_to, create, delete and get.
begin;
select plan(52);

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

-- Run `sql` as the role that runs migrations, with `account` as auth.uid(),
-- the way a definer function called by that member sees it.
create function pg_temp.as_claims(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', account)::text, true);
  perform set_config('request.jwt.claim.sub', coalesce(account::text, ''), true);
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- Create a post; the new id, or the error.
create function pg_temp.post(
  account uuid, acting_as uuid, body text, grp uuid default null,
  photos uuid[] default null, lang text default 'en', link text default null
) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(acting_as => %L, content_language => %L,
       text => %L, photo_ids => %L, link => %L, "group" => %L)',
    acting_as, lang, body, photos, link, grp))
$$;

-- get_post's refusal (reason and group id); a delete ('ok' or the error); how
-- many rows of the table itself the account sees for the post.
create function pg_temp.why(account uuid, post uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select row(unavailable, group_id)::text from api.get_post(%L)', post)) $$;
create function pg_temp.del(account uuid, post uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select ''ok'' from (select api.delete_post(%L)) x', post)) $$;
create function pg_temp.table_rows(account uuid, post uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select count(*)::text from content.posts where post_id = %L', post)) $$;

-- What post_snapshot gives each viewer: 'snap' or '-'.
create function pg_temp.snaps(viewers uuid[], post uuid) returns text[]
language sql as $$
  select array(
    select pg_temp.as_claims(v, format(
      'select case when content.post_snapshot(%L) is null then ''-'' else ''snap'' end', post))
    from unnest(viewers) with ordinality u(v, i) order by i)
$$;

-- What a viewer gets on both read paths: the view, then get_post.
create function pg_temp.sees(account uuid, post uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce((select ''view'' from content.posts_visible where post_id = %1$L), ''-'')
       || ''/'' || (select coalesce(unavailable, ''post'') from api.get_post(%1$L))', post))
$$;

create function pg_temp.matrix(viewers uuid[], post uuid) returns text[]
language sql as $$
  select array(select pg_temp.sees(v, post) from unnest(viewers) with ordinality u(v, i) order by i)
$$;

-- People: author, member, non-member, blocked by the author, blocker of the
-- author, muter of the author, a moderator who isn't a member, a page manager.
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset n_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset k_
select tests.make_member() as id \gset u_
select tests.make_member() as id \gset d_
select tests.make_account() as id \gset gate_
select actors.actor_of(:'a_id') as id \gset aa_
select actors.actor_of(:'m_id') as id \gset ma_
select actors.actor_of(:'n_id') as id \gset na_
insert into identity.roles (account_id, role) values (:'d_id', 'moderator');
insert into graph.blocks (blocker_actor_id, blocked_actor_id)
values (:'aa_id', actors.actor_of(:'b_id')), (actors.actor_of(:'k_id'), :'aa_id');
insert into graph.mutes (muter_actor_id, muted_actor_id) values (actors.actor_of(:'u_id'), :'aa_id');

insert into groups.groups (name, visibility, join_policy)
values ('Night Owls', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.memberships (group_id, actor_id, role)
select :'priv_id', actors.actor_of(x), case when x = :'a_id' then 'owner' else 'member' end
from unnest(array[:'a_id', :'m_id', :'b_id', :'k_id', :'u_id']::uuid[]) x;

select actors.upsert_organization('test', 'p1', 'Page One') as id \gset page_
insert into actors.page_roles (page_actor_id, account_id) values (:'page_id', :'m_id');

select array[:'a_id', :'m_id', :'n_id', :'b_id', :'k_id', :'u_id', :'d_id']::uuid[] as v \gset viewers_

-- Creating ---------------------------------------------------------------------
select pg_temp.post(:'a_id', :'aa_id', 'Hello, private group', :'priv_id') as id \gset privpost_
select pg_temp.post(:'a_id', :'aa_id', 'Hello everyone') as id \gset pubpost_

select is(
  (select row(author_actor_id, account_id, group_id, content_language, state)::text
   from content.posts where post_id = :'privpost_id'),
  row(:'aa_id'::uuid, :'a_id'::uuid, :'priv_id'::uuid, 'en', 'published')::text,
  'a member posts in their group');
select is(
  (select count(*)::integer from kernel.domain_events
   where event_type = 'post.published' and payload ->> 'post_id' in (:'privpost_id', :'pubpost_id')
     and not payload ? 'text'),
  2, 'each post emits post.published with ids, not text');

-- The visibility matrix: author, member, non-member, blocked, blocker, muter, moderator.
select is(pg_temp.matrix(:'viewers_v', :'privpost_id'),
  array['view/post', 'view/post', '-/private_group', '-/gone', '-/gone', '-/gone', '-/private_group'],
  'a private-group post: members only, never across a block or mute, moderators get no exception');
select is(pg_temp.matrix(:'viewers_v', :'pubpost_id'),
  array['view/post', 'view/post', 'view/post', '-/gone', '-/gone', '-/gone', 'view/post'],
  'a public post: everyone but those blocked either way and the muter');
select is(
  pg_temp.as_account(:'n_id', format(
    'select group_id::text from api.get_post(%L)', :'privpost_id')),
  :'priv_id', 'private_group comes with the group id');
select is(pg_temp.table_rows(:'n_id', :'privpost_id'), '0',
  'the table itself shows a non-member nothing from the private group');
select is(
  array[pg_temp.table_rows(:'b_id', :'pubpost_id'), pg_temp.table_rows(:'k_id', :'pubpost_id')],
  array['0', '0'], 'the table itself shows nothing across a block, either way');
select is(pg_temp.snaps((:'viewers_v')::uuid[] || null::uuid, :'privpost_id'),
  array['snap', 'snap', '-', '-', '-', '-', '-', 'snap'],
  'post_snapshot follows the same matrix, and the server sees it');
select hasnt_column('content', 'posts_visible', 'account_id',
  'posts_visible does not carry the account behind a post');
select is(
  pg_temp.as_claims(:'m_id', format(
    'select coalesce(unavailable, ''post'') from content.get_post(%L, %L)', :'a_id', :'pubpost_id')),
  'kv:forbidden', 'get_post answers only for the caller');
select is(
  pg_temp.as_account(:'n_id', format(
    'select row(text, author_actor_id)::text from api.get_post(%L)', :'privpost_id')),
  '(,)', 'an unavailable post carries no content');

-- Held ---------------------------------------------------------------------------
insert into moderation.word_filter (term, list) values ('zzheld', 'hold');
select is(
  pg_temp.as_account(:'a_id', format(
    'select row(state, reason)::text from api.create_post(acting_as => %L,
       content_language => ''en'', text => ''zzheld words'')', :'aa_id')),
  '(held,held_term)', 'a held term holds the post and says why');
select post_id as id from content.posts where state = 'held' \gset heldpost_
select is(pg_temp.matrix(array[:'a_id', :'m_id', :'n_id', :'d_id']::uuid[], :'heldpost_id'),
  array['view/post', '-/gone', '-/gone', '-/gone'], 'a held post is visible to its author only');
select is(
  array[pg_temp.table_rows(:'a_id', :'heldpost_id'), pg_temp.table_rows(:'m_id', :'heldpost_id')],
  array['1', '0'], 'the table itself shows a held post to its author only');
select pg_temp.post(:'a_id', :'aa_id', 'zzheld in the group', :'priv_id') as id \gset heldpriv_
select is(pg_temp.matrix(:'viewers_v', :'heldpriv_id'),
  array['view/post', '-/gone', '-/gone', '-/gone', '-/gone', '-/gone', '-/gone'],
  'a held post in a private group: its author only, not members, blocked, blocker or muter');
select is(pg_temp.why(:'m_id', :'heldpriv_id'), '(gone,)', 'a held post is gone, with no group id');
select is(pg_temp.snaps(array[:'a_id', :'m_id']::uuid[], :'heldpriv_id'), array['snap', '-'],
  'post_snapshot shows a held post to its author only');
select tests.make_member() as id \gset w_
insert into moderation.sanctions (account_id, kind) values (:'w_id', 'warning');
select is(
  pg_temp.as_account(:'w_id', format(
    'select row(state, reason)::text from api.create_post(acting_as => %L,
       content_language => ''en'', text => ''Hello'')', actors.actor_of(:'w_id'))),
  '(held,held_for_review)', 'a low trust tier holds the post for review');
insert into moderation.word_filter (term, list) values ('zzblock', 'block');
select is(pg_temp.post(:'a_id', :'aa_id', 'zzblock words'), 'kv:blocked_term',
  'a blocked term is refused');

-- Hidden and inactive author -------------------------------------------------------------
insert into moderation.hidden_subjects (subject_type, subject_id) values ('post', :'pubpost_id');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('post', :'privpost_id');
select is(pg_temp.sees(:'m_id', :'pubpost_id'), '-/gone', 'a hidden post is gone');
select is(pg_temp.why(:'m_id', :'privpost_id'), '(gone,)',
  'a hidden post in a group is gone, with no group id');
delete from moderation.hidden_subjects where subject_id in (:'pubpost_id', :'privpost_id');
select pg_temp.post(:'n_id', :'na_id', 'Leaving soon') as id \gset npost_
update actors.actors set status = 'inactive' where actor_id = :'na_id';
select is(pg_temp.sees(:'m_id', :'npost_id'), '-/gone', 'an inactive author''s posts are gone');
update actors.actors set status = 'active' where actor_id = :'na_id';

insert into groups.groups (name, visibility, join_policy)
values ('Day Birds', 'public', 'open') returning group_id as id \gset day_
insert into groups.memberships (group_id, actor_id, role)
values (:'day_id', :'aa_id', 'owner'), (:'day_id', :'ma_id', 'member');
select pg_temp.post(:'a_id', :'aa_id', 'Morning', :'day_id') as id \gset daypost_
update groups.groups set state = 'deleted' where group_id = :'day_id';
select is(pg_temp.matrix(array[:'a_id', :'m_id', :'n_id']::uuid[], :'daypost_id'),
  array['-/gone', '-/gone', '-/gone'], 'a post in an inactive group is gone, not private_group');
select is(pg_temp.why(:'m_id', :'daypost_id'), '(gone,)', 'and comes with no group id');

-- Acting as a page ----------------------------------------------------------------------
select pg_temp.post(:'m_id', :'page_id', 'News from the page', :'priv_id') as id \gset pagepost_
select is(
  (select row(author_actor_id, account_id)::text from content.posts where post_id = :'pagepost_id'),
  row(:'page_id'::uuid, :'m_id'::uuid)::text,
  'a member posts as a page they manage; the row records the account behind it');
select is(
  pg_temp.as_account(:'m_id', format(
    'select row(author_actor_id, mine)::text from api.get_post(%L)', :'pagepost_id')),
  row(:'page_id'::uuid, true)::text, 'get_post shows the page as author');

-- Refused ---------------------------------------------------------------------------
select is(pg_temp.post(:'gate_id', :'aa_id', 'hi'), 'kv:not_active', 'not eligible: refused');
select is(pg_temp.post(:'n_id', :'na_id', 'hi', :'priv_id'), 'kv:forbidden',
  'a non-member may not post in a group');
select is(pg_temp.post(:'n_id', :'page_id', 'hi'), 'kv:forbidden',
  'nor as a page they don''t manage');
select is(pg_temp.post(:'n_id', :'aa_id', 'hi'), 'kv:forbidden', 'nor as another member');
select is(pg_temp.post(:'n_id', :'na_id', 'hi', lang => 'de'), 'kv:invalid',
  'content language is en, fr or lou');
select is(pg_temp.post(:'n_id', :'na_id', '   '), 'kv:invalid', 'an empty post is refused');

insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
select id, :'a_id', 'post', 'posts', :'a_id' || '/' || id, 10, 10, 100
from (select gen_random_uuid() as id from generate_series(1, 5)) g;
select array_agg(media_id order by media_id) as ids from media.media
where owner_account_id = :'a_id' \gset photos_
select is(pg_temp.post(:'a_id', :'aa_id', 'pics', photos => (:'photos_ids')::uuid[]),
  'kv:too_many_photos', 'more photos than content.max_photos is refused');
select pg_temp.post(:'a_id', :'aa_id', 'pics', photos => ((:'photos_ids')::uuid[])[1:2]) as id \gset picpost_
select is((select cardinality(photo_media_ids) from content.posts where post_id = :'picpost_id'), 2,
  'up to the limit, photos are kept');
select is(pg_temp.post(:'n_id', :'na_id', 'pics', photos => ((:'photos_ids')::uuid[])[1:1]),
  'kv:invalid', 'photos must be the poster''s own');
select is(pg_temp.post(:'a_id', :'aa_id', 'pics',
    photos => array[((:'photos_ids')::uuid[])[1], ((:'photos_ids')::uuid[])[1]]),
  'kv:invalid', 'the same photo twice is refused');
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
select id, :'a_id', 'avatar', 'media', :'a_id' || '/' || id, 10, 10, 100
from (select gen_random_uuid() as id) g
returning media_id as id \gset avatar_
select is(pg_temp.post(:'a_id', :'aa_id', 'pics', photos => array[:'avatar_id']::uuid[]),
  'kv:invalid', 'only media uploaded for posts');
select is(
  array[pg_temp.post(:'n_id', :'na_id', 'see', link => 'ftp://example.test/x'),
        pg_temp.post(:'n_id', :'na_id', 'see', link => 'https://example.test/' || repeat('a', 2048)),
        (pg_temp.post(:'n_id', :'na_id', 'see', link => 'https://example.test/a') ~ '^[0-9a-f-]{36}$')::text],
  array['kv:invalid', 'kv:invalid', 'true'],
  'a link must be http or https and at most 2048 characters');
select ok(exists (select from media.referrers where table_schema = 'content'),
  'post photos are media referrers');

update kernel.config set value = '{"count": 0, "period_seconds": 3600}'
where key in ('moderation.limit_post_new', 'moderation.limit_post_standard');
select is(pg_temp.post(:'n_id', :'na_id', 'one more'), 'kv:rate_limited', 'rate limited: refused');
update kernel.config set value = '{"count": 50, "period_seconds": 86400}'
where key in ('moderation.limit_post_new', 'moderation.limit_post_standard');

-- Deleting ---------------------------------------------------------------------------
select is(pg_temp.del(:'m_id', :'pubpost_id'), 'kv:not_found',
  'only the account behind a post deletes it');
select is(pg_temp.del(:'a_id', :'pubpost_id'), 'ok', 'the author deletes their post');
select is(pg_temp.del(:'a_id', :'pubpost_id'), 'ok', 'deleting again is a no-op');
select is(
  (select count(*)::integer from kernel.domain_events
   where event_type = 'post.deleted' and payload ->> 'post_id' = :'pubpost_id'),
  1, 'post.deleted is emitted once');
insert into actors.page_roles (page_actor_id, account_id) values (:'page_id', :'n_id');
select is(pg_temp.del(:'n_id', :'pagepost_id'), 'kv:not_found',
  'another manager of the page cannot delete the first one''s post');
select is(pg_temp.matrix(array[:'a_id', :'m_id']::uuid[], :'pubpost_id'),
  array['-/gone', '-/gone'], 'a deleted post is gone, for its author too');
select is(
  (select row(state, payload ->> 'post_id')::text from content.posts, kernel.domain_events
   where post_id = :'pubpost_id' and event_type = 'post.deleted'
     and payload ->> 'post_id' = :'pubpost_id'),
  row('deleted', :'pubpost_id')::text, 'the row stays, marked deleted, and post.deleted is emitted');

-- Suspended ---------------------------------------------------------------------------
select tests.make_member() as id \gset t_
select pg_temp.post(:'t_id', actors.actor_of(:'t_id'), 'Before') as id \gset tpost_
insert into moderation.sanctions (account_id, kind, until)
values (:'t_id', 'suspension', now() + interval '3 days');
select is(
  array[pg_temp.post(:'t_id', actors.actor_of(:'t_id'), 'After'), pg_temp.del(:'t_id', :'tpost_id')],
  array['kv:suspended', 'ok'], 'under a suspension a member cannot post, but can delete their own');
select tests.make_member() as id \gset s_
select actors.actor_of(:'s_id') as id \gset sa_
select pg_temp.post(:'s_id', :'sa_id', 'Before') as id \gset spost_
select identity.advance(:'s_id', 'suspend') as done \gset
select is(
  array[pg_temp.post(:'s_id', :'sa_id', 'After'), pg_temp.del(:'s_id', :'spost_id'),
        pg_temp.why(:'s_id', :'spost_id')],
  array['kv:not_active', 'kv:not_active', 'kv:not_active'],
  'an account whose access is suspended cannot create, delete or read a post');

-- Subject type and service-side subject posts ---------------------------------------
select is(
  (select row(owner_fn, (select row(s.scope_kind, s.scope_id) from content.post_scope(:'privpost_id') s))::text
   from moderation.subject_types where type = 'post'),
  row('content.post_owner(uuid)', row('group', :'priv_id'::uuid))::text,
  'posts are a subject type, scoped to their group');
select ok(
  not has_function_privilege('authenticated',
    'content.publish_subject_post(uuid,text,uuid,jsonb,text,boolean)', 'execute'),
  'members cannot publish subject posts');
select content.publish_subject_post(:'page_id', 'article', gen_random_uuid(),
  '{"title": "Headline"}', 'en') as id \gset subjpost_
select is(pg_temp.sees(:'n_id', :'subjpost_id'), 'view/post',
  'a page''s subject post is published for everyone');

select * from finish();
rollback;
