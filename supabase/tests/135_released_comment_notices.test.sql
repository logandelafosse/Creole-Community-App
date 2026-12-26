-- 0104: a held comment that a moderator or an organizer publishes tells the post's author, in
-- a group too, unless the author can no longer read it or one of the two blocks the other.
begin;
select plan(15);

-- As the member, or as the server when `account` is null.
create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  if account is null then perform tests.set_service(); else perform tests.set_member(account); end if;
  execute sql into result;
  perform tests.reset_role();
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;
create function pg_temp.post(account uuid, grp uuid) returns uuid language sql as $$
  select pg_temp.as_account(account, format('select post_id::text from api.create_post(
    acting_as => %L, content_language => ''en'', text => ''Hello'', "group" => %L)',
    actors.actor_of(account), grp))::uuid $$;
-- A comment with a held term: its id.
create function pg_temp.held(account uuid, post uuid) returns uuid language sql as $$
  select pg_temp.as_account(account, format('select comment_id::text from api.add_comment(
    post => %L, text => ''A zzheld word'', acting_as => %L)', post, actors.actor_of(account)))::uuid $$;
create function pg_temp.publish(who uuid, comment uuid) returns text language sql as $$
  select case when pg_temp.as_account(who, format('select api.act(%L, ''restore'', ''Fine'')::text',
    jsonb_build_object('subject_type', 'comment', 'subject_id', comment))) ~ '^\d+$'
    then 'ok' else 'no' end $$;
-- The notices the comment's newest event makes, delivered as the server does.
create function pg_temp.told(comment uuid) returns text language sql as $$
  select pg_temp.as_account(null, format('select api.deliver_notifications(%s)::text',
    (select max(id) from kernel.domain_events
     where event_type = 'comment.created' and payload ->> 'comment_id' = comment::text))) $$;

select tests.make_member() as a_id, tests.make_member() as b_id, tests.make_member() as c_id,
  tests.make_member() as o_id, tests.make_member() as mod_id \gset
insert into identity.roles (account_id, role) values (:'mod_id', 'moderator');
insert into moderation.word_filter (term, list) values ('zzheld', 'hold');
insert into groups.groups (name, visibility, join_policy)
values ('Porch', 'public', 'open') returning group_id as id \gset pub_
insert into groups.groups (name, visibility, join_policy)
values ('Kitchen', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.memberships (group_id, actor_id, role)
select g, actors.actor_of(m), case when m = :'o_id' then 'organizer' else 'member' end
from unnest(array[:'pub_id', :'priv_id']::uuid[]) g, unnest(array[:'a_id', :'b_id', :'c_id', :'o_id']::uuid[]) m;

-- Ada writes the posts, Bea and Cal comment.
select pg_temp.post(:'a_id', null) as open_post, pg_temp.post(:'a_id', :'pub_id') as pub_post,
  pg_temp.post(:'a_id', :'priv_id') as priv_post \gset
select pg_temp.held(:'b_id', :'open_post') as h_open, pg_temp.held(:'b_id', :'pub_post') as h_pub,
  pg_temp.held(:'b_id', :'priv_post') as h_priv, pg_temp.held(:'c_id', :'priv_post') as h_priv2 \gset

select is(pg_temp.told(:'h_pub'), '0', 'a comment still held tells nobody');
select is(pg_temp.publish(:'mod_id', :'h_open') || pg_temp.told(:'h_open'), 'ok1',
  'published by a moderator, a comment on a post outside a group tells its author');
select is(pg_temp.publish(:'mod_id', :'h_pub') || pg_temp.told(:'h_pub'), 'ok1', 'so does one in a public group');
select is(pg_temp.publish(:'mod_id', :'h_priv') || pg_temp.told(:'h_priv'), 'ok1',
  'and one in a private group the moderator is not in');
select is(pg_temp.publish(:'o_id', :'h_priv2') || pg_temp.told(:'h_priv2'), 'ok1',
  'and one that an organizer publishes');
select is(
  (select array_agg(distinct n.type || ':' || (n.recipient_account_id = :'a_id')) from notifications.notifications n),
  array['reply:true'], 'only Ada is told, as of any comment');
select is(pg_temp.told(:'h_priv2'), '0', 'once');

-- Who is not told.
select pg_temp.held(:'b_id', :'priv_post') as h_left \gset
delete from groups.memberships where group_id = :'priv_id' and actor_id = actors.actor_of(:'a_id');
select is(pg_temp.publish(:'mod_id', :'h_left') || pg_temp.told(:'h_left'), 'ok0',
  'an author who left the private group is not told');
select pg_temp.held(:'b_id', :'pub_post') as h_block \gset
insert into graph.blocks (blocker_actor_id, blocked_actor_id)
values (actors.actor_of(:'a_id'), actors.actor_of(:'b_id'));
select is(pg_temp.publish(:'mod_id', :'h_block') || pg_temp.told(:'h_block'), 'ok0',
  'nor of a comment by someone they block');
select is(
  (select payload -> 'recipients' from kernel.domain_events
   where event_type = 'comment.created' and payload ->> 'comment_id' = :'h_block' and payload ->> 'state' = 'published'),
  '[]'::jsonb, 'which the event says already');
select pg_temp.held(:'c_id', :'pub_post') as h_mute \gset
insert into graph.mutes (muter_actor_id, muted_actor_id)
values (actors.actor_of(:'a_id'), actors.actor_of(:'c_id'));
select is(pg_temp.publish(:'mod_id', :'h_mute') || pg_temp.told(:'h_mute'), 'ok0', 'or mute');
delete from graph.mutes;
select pg_temp.held(:'c_id', :'pub_post') as h_gone \gset
select pg_temp.as_account(:'a_id', format('select api.delete_post(%L)::text', :'pub_post')) as x \gset ignored_
select is(pg_temp.publish(:'mod_id', :'h_gone') || pg_temp.told(:'h_gone'), 'ok0', 'or on a post they deleted');
select is(
  (select payload -> 'recipients' from kernel.domain_events
   where event_type = 'comment.created' and payload ->> 'comment_id' = :'h_gone' and payload ->> 'state' = 'published'),
  '[]'::jsonb, 'which the event says too');
select pg_temp.post(:'c_id', :'pub_id') as own_post \gset
select pg_temp.held(:'c_id', :'own_post') as h_own \gset
select is(pg_temp.publish(:'mod_id', :'h_own') || pg_temp.told(:'h_own'), 'ok0', 'nor of their own comment');
select is((select count(*)::integer from notifications.notifications),
  (select count(*)::integer from notifications.notifications where type = 'reply' and recipient_account_id = :'a_id'),
  'nobody else heard anything');

select * from finish();
rollback;
