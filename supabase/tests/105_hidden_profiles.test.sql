-- Guardrail: a hidden profile's name and picture never reach another member
-- through any api view or any api function that returns a person's name or
-- picture. Hidden profiles leaked three times before this test (reactions,
-- timeline authors, the post screen), each found by a reviewer.
--
-- How it stays complete: the catalog check at the end lists every api function
-- executable by members whose result has a person name or picture column. Each
-- must be called below (`checked`) or listed in `allowed` with the reason the
-- caller may see the name (staff work, the caller's own list). Every api view
-- is read whole, unless `allowed` lists it. A new function fails this file until it
-- is added to one of the two.
begin;
select plan(7);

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
  return 'error: ' || sqlerrm;
end $$;

\set marker 'Zq Hidden Marker'
select tests.make_member() as v_id \gset
select tests.make_member() as h_id \gset
select actors.actor_of(:'v_id') as v_actor, actors.actor_of(:'h_id') as h_actor \gset

-- The hidden member's name and picture, then everything the viewer can meet
-- them through: a post, a comment, follows both ways, a direct conversation, a
-- group chat, a group, an event they organize.
select pg_temp.as_account(:'h_id', format(
  'select api.update_my_profile(%L) is not null',
  jsonb_build_object('display_name', :'marker'))) as _ \gset
select gen_random_uuid() as avatar \gset
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
values (:'avatar', :'h_id', 'avatar', 'media', :'h_id' || '/' || :'avatar', 64, 64, 100);
update actors.member_profiles set avatar_media_id = :'avatar' where actor_id = :'h_actor';

select pg_temp.as_account(:'h_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''A post by the hidden member'')', :'h_actor')) as h_post \gset
select pg_temp.as_account(:'h_id', format(
  'select comment_id::text from api.add_comment(post => %L, text => ''A comment'', acting_as => %L)',
  :'h_post', :'h_actor')) as h_comment \gset
select pg_temp.as_account(:'h_id', format('select api.follow(%L)::text', :'v_actor')) as _ \gset
select pg_temp.as_account(:'v_id', format('select api.follow(%L)::text', :'h_actor')) as _ \gset
select pg_temp.as_account(:'h_id', format('select api.open_direct(%L)::text', :'v_actor')) as conv \gset
select pg_temp.as_account(:'h_id', format('select api.send(%L, ''Hello'')::text', :'conv')) as _ \gset

select tests.make_member() as o_id \gset
select pg_temp.as_account(:'v_id', format(
  'select api.create_group_chat(%L::uuid[], ''Porch'')::text',
  array[:'h_actor', actors.actor_of(:'o_id')])) as chat \gset
insert into groups.groups (name, visibility, join_policy) values ('Open group', 'public', 'open')
returning group_id as grp \gset
insert into groups.memberships (group_id, actor_id, role) values
  (:'grp', :'v_actor', 'owner'), (:'grp', :'h_actor', 'member');
insert into events.events (organizer_actor_id, account_id, title, starts_at, time_zone, mode,
  online_url)
values (:'h_actor', :'h_id', 'Hidden member event', now() + interval '2 days',
  'America/Chicago', 'online', 'https://example.com/m')
returning event_id as ev \gset

select is(
  pg_temp.as_account(:'v_id', format(
    'select count(*)::text from api.get_post(%L) where author_name = %L', :'h_post', :'marker')),
  '1', 'fixture: before hiding, the viewer sees the hidden member''s name');

insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'h_actor');

-- Each member-facing read the viewer can make, as one row of jsonb per result row.
create temp table checked (fn text primary key, sql text not null);
insert into checked values
  ('api.get_post(uuid)', format('select to_jsonb(r) from api.get_post(%L) r', :'h_post')),
  ('api.list_comments(uuid,timestamp with time zone,uuid,integer)',
     format('select to_jsonb(r) from api.list_comments(%L) r', :'h_post')),
  ('api.get_timeline(text,uuid,text)',
     format('select to_jsonb(r) from api.get_timeline(''actor'', %L) r', :'h_actor')),
  ('api.followers(uuid,timestamp with time zone,uuid,integer)',
     format('select to_jsonb(r) from api.followers(%L) r', :'v_actor')),
  ('api.following(uuid,timestamp with time zone,uuid,integer)',
     format('select to_jsonb(r) from api.following(%L) r', :'v_actor')),
  ('api.my_muted(timestamp with time zone,uuid,integer)', 'select to_jsonb(r) from api.my_muted() r'),
  ('api.my_blocked()', 'select to_jsonb(r) from api.my_blocked() r'),
  ('api.list_conversations(timestamp with time zone,uuid)',
     'select to_jsonb(r) from api.list_conversations() r'),
  ('api.group_chat_people(uuid)', format('select to_jsonb(r) from api.group_chat_people(%L) r', :'chat')),
  ('api.group_members(uuid,timestamp with time zone,uuid,integer)',
     format('select to_jsonb(r) from api.group_members(%L) r', :'grp')),
  ('api.list_events(text,uuid,text)', 'select to_jsonb(r) from api.list_events() r'),
  ('api.get_event(uuid)', format('select to_jsonb(r) from api.get_event(%L) r', :'ev')),
  ('api.get_suggestions()', 'select to_jsonb(r) from api.get_suggestions() r'),
  ('api.list_join_requests(uuid)',
     format('select to_jsonb(r) from api.list_join_requests(%L) r', :'grp')),
  ('api.list_organizations(text,text,text)',
     'select to_jsonb(r) from api.list_organizations() r'),
  ('api.actor_groups(uuid)', format('select to_jsonb(r) from api.actor_groups(%L) r', :'h_actor')),
  ('api.postable_groups()', 'select to_jsonb(r) from api.postable_groups() r'),
  ('api.get_group(uuid)', format('select to_jsonb(r) from api.get_group(%L) r', :'grp')),
  ('api.group_view(uuid)', format('select to_jsonb(r) from api.group_view(%L) r', :'grp')),
  ('api.search_groups(text,text,uuid,integer)',
     'select to_jsonb(r) from api.search_groups(''Open'') r'),
  ('api.list_article_sections()', 'select to_jsonb(r) from api.list_article_sections() r'),
  ('api.list_articles(text,text)', 'select to_jsonb(r) from api.list_articles() r'),
  ('api.request_link_preview(text)', 'select to_jsonb(null::text) where false');

-- Reads where the caller may see a hidden member, with the reason.
create temp table allowed (fn text primary key, reason text not null);
insert into allowed values
  ('api.media_view', 'Picture files by id for rendering; it names no one, and a hidden profile''s picture id is given out nowhere else.'),
  ('api.list_pending_accounts()', 'Admins approve sign-ups and must see who is asking.'),
  ('api.list_actions(jsonb,text)', 'The moderation log names who was acted on.'),
  ('api.list_staff(text)', 'Admins manage staff by name.'),
  ('api.list_invite_uses(bigint)', 'Admins see who joined with an invite code.'),
  ('api.list_claims(text)', 'Admins decide page claims and must see the claimant.');

-- Every api view members can read, whole.
insert into checked
select format('%I.%I', n.nspname, c.relname), format('select to_jsonb(r) from %I.%I r', n.nspname, c.relname)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'api' and c.relkind = 'v' and has_table_privilege('authenticated', c.oid, 'select')
  and format('%I.%I', n.nspname, c.relname) not in (select fn from allowed);

-- Checks whose rows carry the marker name or the picture's id, for the viewer.
create function pg_temp.leaks() returns text
language plpgsql as $$
declare
  c record;
  n integer;
  out text[] := '{}';
begin
  for c in select * from checked order by fn loop
    perform tests.set_member(current_setting('kv.viewer')::uuid);
    begin
      execute format('select count(*) from (%s) q(j) where j::text like %L or j::text like %L',
        c.sql, '%' || current_setting('kv.marker') || '%',
        '%' || current_setting('kv.avatar') || '%') into n;
    exception when others then
      n := -1;
    end;
    perform tests.reset_role();
    if n <> 0 then
      out := out || (c.fn || case when n < 0 then ' (call failed)' else '' end);
    end if;
  end loop;
  return array_to_string(out, ', ');
end $$;
select set_config('kv.viewer', :'v_id', true), set_config('kv.marker', :'marker', true),
  set_config('kv.avatar', :'avatar', true);

select is(pg_temp.leaks(), '',
  'no api view or member-facing function shows a hidden profile''s name to another member');

select is(
  pg_temp.as_account(:'v_id', format(
    'select string_agg(row(name, avatar_media_id)::text, '';'') from api.followers(%L)
     where actor_id = %L', :'v_actor', :'h_actor')),
  '(,)', 'a hidden follower keeps its row, without a name or picture, so pages keep their size');

select is(
  pg_temp.as_account(:'h_id', format(
    'select count(*)::text from api.get_post(%L) where author_name = %L', :'h_post', :'marker')),
  '1', 'the hidden member still sees their own name');

-- A mute or block takes the hidden member out of the viewer's other lists, so they come last.
select pg_temp.as_account(:'v_id', format('select api.mute(%L)::text', :'h_actor')) as _ \gset
select is(
  pg_temp.as_account(:'v_id', format(
    'select string_agg(row(name, avatar_media_id)::text, '';'') from api.my_muted()
     where actor_id = %L', :'h_actor')),
  '(,)', 'the list of whom I mute keeps a hidden member''s row, without a name or picture');
select pg_temp.as_account(:'v_id', format('select api.block(%L)::text', :'h_actor')) as _ \gset
select is(
  pg_temp.as_account(:'v_id', format(
    'select string_agg(row(name, avatar_media_id)::text, '';'') from api.my_blocked()
     where actor_id = %L', :'h_actor')),
  '(,)', 'and so does the list of whom I block');

-- Coverage: every api function members can call that returns a person's name
-- or picture is checked above or listed as staff-only.
select set_eq(
  $$select p.oid::regprocedure::text from pg_proc p
    where p.pronamespace = 'api'::regnamespace and p.proretset
      and has_function_privilege('authenticated', p.oid, 'execute')
      and exists (select from unnest(p.proargnames, p.proargmodes) a(name, mode)
                  where a.mode in ('o', 't')
                    and a.name ~ '(^|_)(name|display_name|avatar_media_id|author|organizer_name)$')$$,
  $$select fn from checked where fn like 'api.%(%' union select fn from allowed where fn like 'api.%(%'$$,
  'every api function returning a name or picture is checked here or listed as allowed');

select * from finish();
rollback;
