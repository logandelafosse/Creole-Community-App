-- 0154: the robot accounts that try the app on a real server are seen by nobody. Every read
-- a member can make is called as a plain member and as an admin, with the ids of what the
-- robots made, and none may answer with a robot, their group or anything of theirs. The
-- same calls as a robot do find them, so the test can't pass by asking for nothing.
--
-- How it stays complete: the check at the end lists every api function a member can call
-- that only reads. A new one fails this file until it is in `checked`, or in `personal`
-- with the reason it can't show anyone else.
begin;
select plan(56);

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
create function pg_temp.set_up(a uuid, b uuid, c uuid) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  result := api.enroll_robots(writer => a, reader => b, keeper => c);
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- Setting them up -------------------------------------------------------------------------------

select tests.make_member() as id \gset v_
select tests.make_member() as id \gset ad_
insert into identity.roles (account_id, role) values (:'ad_id', 'admin'), (:'ad_id', 'moderator');
select tests.make_account() as id \gset w_
select tests.make_account() as id \gset r_
select tests.make_account() as id \gset k_

select is(pg_temp.set_up(:'v_id', :'r_id', :'k_id'), 'kv:not_a_new_account',
  'a member can''t be turned into a robot, and so be hidden');
select is(pg_temp.set_up(:'w_id', :'r_id', gen_random_uuid()), 'kv:not_a_new_account',
  'nor can an account that isn''t there');
select is((select count(*) from identity.robots), 0::bigint, 'and a refusal leaves no robot');

select pg_temp.set_up(:'w_id', :'r_id', :'k_id') as id \gset g_
select is(
  (select string_agg(r.job || ':' || a.access_state || ':' || p.display_name, ', ' order by r.job)
   from identity.robots r join identity.accounts a using (account_id)
   join actors.member_profiles p on p.actor_id = actors.actor_of(r.account_id)),
  'keeper:active:Robot keeper, reader:active:Robot reader, writer:active:Robot writer',
  'three new accounts are the robots, through sign-up and named');
select is(
  (select g.visibility || ':' || string_agg(m.role, ',' order by m.role)
   from groups.groups g join groups.memberships m using (group_id)
   where g.group_id = :'g_id' group by g.visibility),
  'private:member,member,owner', 'with one private group of their own');
select is(pg_temp.set_up(:'w_id', :'r_id', :'k_id'), :'g_id',
  'the same call again changes nothing');
select is(pg_temp.set_up(:'r_id', :'w_id', :'k_id'), 'kv:robots_exist',
  'other robots can''t be added beside them');
select matches(
  pg_temp.as_account(:'v_id', format('select api.enroll_robots(%L, %L, %L)::text',
    :'w_id', :'r_id', :'k_id')),
  'permission denied', 'a member can''t set up robots');
select matches(pg_temp.as_account(:'ad_id', 'select count(*)::text from identity.robots'),
  'permission denied', 'and an admin can''t read the list');

select actors.actor_of(:'v_id') as actor \gset v_
select actors.actor_of(:'w_id') as actor \gset w_
select actors.actor_of(:'r_id') as actor \gset r_
select actors.actor_of(:'k_id') as actor \gset k_

-- As if they were on Find people's list, so that something has to keep them off it.
update actors.member_profiles set professions = array['cook']
where actor_id in (:'w_actor', :'r_actor', :'k_actor');

-- What the robots do -----------------------------------------------------------------------------

select pg_temp.as_account(:'v_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''A post by a member'')', :'v_actor')) as post \gset v_
select pg_temp.as_account(:'w_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''Check 14:00'', "group" => %L)', :'w_actor', :'g_id')) as post \gset w_
-- Not something they do, but it must not matter where a robot posts.
select pg_temp.as_account(:'w_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''Check in the open'')', :'w_actor')) as open_post \gset w_
select pg_temp.as_account(:'w_id', format(
  'select comment_id::text from api.add_comment(post => %L, text => ''Check'', acting_as => %L)',
  :'w_post', :'w_actor')) as comment \gset w_
insert into content.comments (post_id, author_actor_id, account_id, text, state)
values (:'v_post', :'w_actor', :'w_id', 'Check on a member', 'published');
insert into content.reactions (target_type, target_id, actor_id, kind)
values ('post', :'v_post', :'w_actor', 'like');
insert into graph.follows (follower_actor_id, followee_actor_id)
values (:'w_actor', :'v_actor'), (:'w_actor', :'r_actor'), (:'r_actor', :'w_actor');
select pg_temp.as_account(:'w_id', format('select api.open_direct(%L)::text', :'r_actor')) as conv \gset w_
select pg_temp.as_account(:'w_id', format('select api.send(%L, ''Check'')::text', :'w_conv')) as _ \gset
select pg_temp.as_account(:'w_id', format('select api.create_group_chat(array[%L, %L]::uuid[], ''Check'')::text',
  :'r_actor', :'k_actor')) as chat \gset w_
select pg_temp.as_account(:'w_id', format('select c.event_id::text from api.create_event(%L) c',
  jsonb_build_object('group', :'g_id', 'content_language', 'en', 'title', 'Check event',
    'starts_at', now() + interval '2 days', 'time_zone', 'America/Chicago', 'mode', 'online',
    'online_url', 'https://example.com/r'))) as event \gset w_
insert into content.post_revisions (post_id, revision, text, content_language)
select :'w_post', coalesce(max(v.revision), 0) + 1, 'Check, edited', 'en'
from content.post_revisions v where v.post_id = :'w_post';
select gen_random_uuid() as photo \gset w_
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
values (:'w_photo', :'w_id', 'avatar', 'media', :'w_id' || '/' || :'w_photo', 10, 10, 100);
update actors.member_profiles set avatar_media_id = :'w_photo' where actor_id = :'w_actor';
select pg_temp.as_account(:'r_id', format(
  'select ''ok'' from (select api.report(''post'', %L, ''spam'')) x', :'w_post')) as done \gset rep_
select case_id as id from moderation.cases where subject_id = :'w_post' \gset c_
select is(:'rep_done'::text, 'ok', 'fixture: a robot reports a robot''s post');

-- Every read, by a member and by an admin -----------------------------------------------------------

create temp table checked (fn text primary key, args text[] not null);
insert into checked values
  ('api.actor_groups(uuid)', array[format('%L', :'w_actor')]),
  ('api.can_message(uuid)', array[format('%L', :'v_actor')]),
  ('api.follow_counts(uuid)', array[format('%L', :'w_actor')]),
  ('api.followers(uuid,timestamp with time zone,uuid,integer)',
     array[format('%L', :'v_actor'), format('%L', :'w_actor')]),
  ('api.following(uuid,timestamp with time zone,uuid,integer)',
     array[format('%L', :'v_actor'), format('%L', :'w_actor')]),
  ('api.get_case(uuid)', array[format('%L', :'c_id')]),
  ('api.get_event(uuid)', array[format('%L', :'w_event')]),
  ('api.get_group(uuid)', array[format('%L', :'g_id')]),
  ('api.get_post(uuid)', array[format('%L', :'w_post'), format('%L', :'w_open_post')]),
  ('api.get_revisions(uuid)', array[format('%L', :'w_post'), format('%L', :'w_open_post')]),
  ('api.get_suggestions()', array['']),
  ('api.get_timeline(text,uuid,text)',
     array['''everyone''', '''following''', format('''actor'', %L', :'w_actor'),
           format('''group'', %L', :'g_id')]),
  ('api.group_chat_people(uuid)', array[format('%L', :'w_chat')]),
  ('api.group_members(uuid,timestamp with time zone,uuid,integer)', array[format('%L', :'g_id')]),
  ('api.group_view(uuid)', array[format('%L', :'g_id')]),
  ('api.list_actions(jsonb,text)', array['''{}''', format('%L',
     jsonb_build_object('by_account', :'k_id'))]),
  ('api.list_comments(uuid,timestamp with time zone,uuid,integer)',
     array[format('%L', :'v_post'), format('%L', :'w_post')]),
  ('api.list_conversations(timestamp with time zone,uuid)', array['']),
  ('api.list_events(text,uuid,text)', array['', format('null, %L', :'g_id')]),
  ('api.list_invite_uses(bigint)', array['1']),
  ('api.list_join_requests(uuid)', array[format('%L', :'g_id')]),
  ('api.list_messages(uuid,timestamp with time zone,uuid)', array[format('%L', :'w_conv')]),
  ('api.list_notifications(timestamp with time zone,uuid)', array['']),
  ('api.list_organizations(text,text,text)', array['', 'search => ''Robot''']),
  ('api.list_people(text,text,boolean,text)', array['', 'search => ''Robot''']),
  ('api.list_pending_accounts()', array['']),
  ('api.list_queue(text,uuid,text)', array['''global'', null', format('''group'', %L', :'g_id')]),
  ('api.list_staff(text)', array['', '''Robot''']),
  ('api.my_blocked()', array['']),
  ('api.my_muted(timestamp with time zone,uuid,integer)', array['']),
  ('api.postable_groups()', array['']),
  ('api.relationship(uuid)', array[format('%L', :'w_actor')]),
  ('api.search_groups(text,text,uuid,integer)', array['', '''Robots''']);

create temp table personal (fn text primary key, reason text not null);
insert into personal values
  ('api.can_create_group()', 'The caller''s own standing.'),
  ('api.feedback_quota()', 'The caller''s own limit.'),
  ('api.feedback_settings()', 'Settings.'),
  ('api.get_gate()', 'The caller''s own account.'),
  ('api.get_invite_default_days()', 'A setting.'),
  ('api.get_message_policy()', 'The caller''s own setting.'),
  ('api.get_my_roles()', 'The caller''s own roles.'),
  ('api.get_preferences()', 'The caller''s own settings.'),
  ('api.get_resource(uuid)', 'The library.'),
  ('api.get_rules(text)', 'The community''s rules.'),
  ('api.get_signup_mode()', 'A setting.'),
  ('api.get_subscribe_url()', 'A setting.'),
  ('api.group_chat_max()', 'A setting.'),
  ('api.list_article_sections()', 'News.'),
  ('api.list_articles(text,text)', 'News.'),
  ('api.list_claims(text)', 'Claims on pages. A robot can''t make one, checked below.'),
  ('api.list_invite_codes(bigint)', 'Codes an admin made; a robot makes none.'),
  ('api.list_learning_resources(text,text)', 'The library.'),
  ('api.list_sign_in_methods()', 'A setting.'),
  ('api.list_word_filter()', 'A setting.'),
  ('api.search_resources(text,text,text,text)', 'The library.'),
  ('api.suggestions_due()', 'The caller''s own sign-up.');

-- Which reads answer `account` with a robot, or with something of theirs.
-- A refusal other than 'not found' or 'not yours' is named in the answer: a call that fails
-- for another reason has shown nothing, and proves nothing.
create function pg_temp.found_by(account uuid) returns text[]
language plpgsql as $$
declare
  c record;
  arg text;
  n integer;
  out text[] := '{}';
begin
  for c in
    select x.fn, regexp_replace(x.fn, '\(.*', '') as call, x.args from checked x
    union all
    select format('%I.%I', v.schemaname, v.viewname), null, array['']
    from pg_views v where v.schemaname = 'api'
      and has_table_privilege('authenticated', format('%I.%I', v.schemaname, v.viewname), 'select')
  loop
    foreach arg in array c.args loop
      perform tests.set_member(account);
      begin
        execute format('select count(*) from %s r where to_jsonb(r)::text ~ %L',
          case when c.call is null then c.fn else c.call || '(' || arg || ')' end,
          current_setting('kv.robots')) into n;
      exception when others then
        n := 0;
        if sqlerrm not in ('kv:not_found', 'kv:forbidden', 'kv:private_group') then
          out := out || (c.fn || ': ' || sqlerrm);
        end if;
      end;
      perform tests.reset_role();
      if n > 0 and not c.fn = any (out) then
        out := out || c.fn;
      end if;
    end loop;
  end loop;
  return array(select x from unnest(out) x order by 1);
end $$;
grant select on checked to public;
select set_config('kv.robots', concat_ws('|', 'Robot', 'Check', :'g_id', :'w_id', :'r_id', :'k_id',
  :'w_actor', :'r_actor', :'k_actor', :'w_post', :'w_open_post', :'w_comment', :'w_conv',
  :'w_event', :'c_id', :'w_photo', :'w_chat'), true);

select is(pg_temp.found_by(:'v_id'), '{}'::text[], 'no read shows a member anything of a robot');
select is(pg_temp.found_by(:'ad_id'), '{}'::text[], 'nor an admin who is a moderator too');

-- The same calls do find them for the robots.
select is(pg_temp.found_by(:'r_id'), array[
  'api.actor_groups(uuid)',
  'api.actor_view',
  'api.followers(uuid,timestamp with time zone,uuid,integer)',
  'api.following(uuid,timestamp with time zone,uuid,integer)',
  'api.get_event(uuid)',
  'api.get_group(uuid)',
  'api.get_post(uuid)',
  'api.get_timeline(text,uuid,text)',
  'api.group_chat_people(uuid)',
  'api.group_members(uuid,timestamp with time zone,uuid,integer)',
  'api.group_view(uuid)',
  'api.list_comments(uuid,timestamp with time zone,uuid,integer)',
  'api.list_conversations(timestamp with time zone,uuid)',
  'api.list_events(text,uuid,text)',
  'api.list_messages(uuid,timestamp with time zone,uuid)',
  'api.list_people(text,text,boolean,text)',
  'api.media_view',
  'api.my_actors',
  'api.my_profile',
  'api.postable_groups()',
  'api.search_groups(text,text,uuid,integer)'],
  'the reading robot finds the others through the same calls');
select is(pg_temp.as_account(:'k_id', format(
  'select count(*)::text from api.list_queue(''group'', %L) where case_id = %L', :'g_id', :'c_id')),
  '1', 'the keeper has the case in their group''s queue');
select is(pg_temp.as_account(:'k_id', format(
  'select api.get_case(%L) ->> ''state''', :'c_id')), 'open', 'and can open it');

-- Counts and side doors ---------------------------------------------------------------------------

select is(
  pg_temp.as_account(:'v_id', format(
    'select comment_count || '':'' || reaction_counts from api.get_post(%L)', :'v_post')),
  '0:{}', 'a robot''s comment and like on a member''s post are not counted for a member');
select is(
  pg_temp.as_account(:'v_id', format('select row(f.*)::text from api.follow_counts(%L) f', :'v_actor')),
  '(0,0)', 'nor is a robot that follows them');
select is(
  pg_temp.as_account(:'v_id', format('select api."join"(%L)', :'g_id')), 'error: kv:not_found',
  'a member can''t ask to join the robots'' group');
select is(
  pg_temp.as_account(:'v_id', format('select api.open_direct(%L)::text', :'w_actor')),
  'error: kv:not_accepting_messages', 'or write to a robot');
select is(
  pg_temp.as_account(:'w_id', format('select api.open_direct(%L)::text', :'v_actor')),
  'error: kv:not_accepting_messages', 'and a robot can''t write to a member');
select matches(
  pg_temp.as_account(:'k_id', format('select api.follow(%L)::text', :'v_actor')),
  '^error: kv:not_found$', 'or follow one');
select matches(
  pg_temp.as_account(:'v_id', format('select api.follow(%L)::text', :'k_actor')),
  '^error: kv:not_found$', 'nor a member a robot');
select is(
  pg_temp.as_account(:'r_id', format(
    'select count(*)::text from api.actor_view where actor_id = %L', :'v_actor')),
  '0', 'or open a member''s profile');
select is(
  pg_temp.as_account(:'r_id', format(
    'select count(*)::text from api.get_timeline(''everyone'') where post_id = %L', :'v_post')),
  '1', 'but Home shows a robot what members post, as it does for anyone');

-- What a robot can't do to a member's things, where it would show.
select pg_temp.as_account(:'v_id', format('select c.event_id::text from api.create_event(%L) c',
  jsonb_build_object('content_language', 'en', 'title', 'A party', 'starts_at',
    now() + interval '2 days', 'time_zone', 'America/Chicago', 'mode', 'online',
    'online_url', 'https://example.com/p'))) as event \gset v_
insert into groups.groups (name, visibility, join_policy) values ('Owls', 'public', 'open')
returning group_id as id \gset owls_
insert into groups.memberships (group_id, actor_id, role) values (:'owls_id', :'v_actor', 'owner');
select is(pg_temp.as_account(:'w_id', format('select api.set_going(%L, true)::text', :'v_event')),
  'error: kv:not_found', 'a robot can''t go to a member''s event');
select is(pg_temp.as_account(:'w_id', format('select api."join"(%L)', :'owls_id')),
  'error: kv:not_found', 'or join a member''s group');
select is(pg_temp.as_account(:'w_id', format(
    'select api.report(''post'', %L, ''spam'')::text', :'v_post')),
  'error: kv:not_found', 'or report a member''s post');
select is(pg_temp.as_account(:'w_id', format(
    'select api.submit_claim(%L, ''Mine'')::text', :'v_actor')),
  'error: kv:forbidden', 'or claim a page');
select is(pg_temp.as_account(:'r_id', format('select api.set_going(%L, true)::text', :'w_event')),
  '1', 'but it can go to a robot''s event');

select is(pg_temp.as_account(:'w_id', $$ select api.create_group('Mine', null, null, 'public', 'open')::text $$),
  'error: kv:forbidden', 'or make a group of its own');

-- Someone who got hold of an id.
select is(pg_temp.as_account(:'ad_id', format('select api.set_suggestions(%L)::text',
    jsonb_build_array(jsonb_build_object('kind', 'group', 'id', :'g_id')))),
  'error: kv:not_found', 'an admin can''t suggest the robots'' group to new members');
select is(pg_temp.as_account(:'v_id', format('select api.block(%L)::text', :'w_actor')),
  'error: kv:not_found', 'a member can''t block a robot, which would name it in their list');
select is(pg_temp.as_account(:'v_id', format('select api.mute(%L)::text', :'w_actor')),
  'error: kv:not_found', 'or mute one');
select is(pg_temp.as_account(:'v_id', format(
    'select api.report(''post'', %L, ''spam'')::text', :'w_open_post')),
  'error: kv:not_found', 'or report one');
select is(pg_temp.as_account(:'v_id', format(
    'select api.report(''profile'', %L, ''spam'')::text', :'w_actor')),
  'error: kv:not_found', 'or report a robot''s profile');
select is(pg_temp.as_account(:'ad_id', format(
    'select api.act(%L, ''hide'', ''x'')::text', jsonb_build_object('case_id', :'c_id'))),
  'error: kv:not_found', 'an admin can''t act on a robot''s case');
select is(pg_temp.as_account(:'ad_id', format(
    'select api.act(%L, ''hide'', ''x'')::text',
    jsonb_build_object('subject_type', 'post', 'subject_id', :'w_open_post'))),
  'error: kv:not_found', 'or on a robot''s post that nobody reported');
select is(pg_temp.as_account(:'ad_id', format('select count(*)::text from api.get_revisions(%L)', :'w_post')),
  'error: kv:not_found', 'or read what a robot''s post said before');

select is(pg_temp.as_account(:'ad_id', format('select api.set_role(%L, ''moderator'', true)::text', :'w_id')),
  'error: kv:not_found', 'or make a robot a moderator');
select is(pg_temp.as_account(:'v_id', format('select api.set_role(%L, ''moderator'', true)::text', :'w_id')),
  'error: kv:forbidden', 'and a member who tries hears what they always hear');

-- A robot's case that waits is the robot check's own news, not the moderators'.
update moderation.cases set opened_at = now() - interval '30 hours' where case_id = :'c_id';
select is((select r.status from ops.expectations e, ops.run_check(e) r where e.key = 'moderation_cases'),
  'pass', 'a robot''s case that waits is not late work for the moderators');
-- Back to this week, for the weekly report below.
update moderation.cases set opened_at = now() where case_id = :'c_id';

-- A robot's event tells no member.
select count(*) as n from notifications.notifications where recipient_account_id in (:'v_id', :'ad_id') \gset before_
select count(notifications.deliver(e.id)) as _ from kernel.domain_events e where e.delivered_at is null \gset
select is(
  (select count(*) from notifications.notifications where recipient_account_id in (:'v_id', :'ad_id')),
  :'before_n'::bigint, 'no member or admin gets a notice because of a robot');

-- Between robots a block works, or the check on blocking would prove nothing.
select is(
  pg_temp.as_account(:'r_id', format(
    'select count(*)::text from api.get_timeline(''group'', %L) where post_id = %L', :'g_id', :'w_post')),
  '1', 'the reader sees the writer''s post');
select pg_temp.as_account(:'r_id', format('select api.block(%L)::text', :'w_actor')) as _ \gset
select is(
  pg_temp.as_account(:'r_id', format(
    'select count(*)::text from api.get_timeline(''group'', %L) where post_id = %L', :'g_id', :'w_post')),
  '0', 'and no longer once they block them');

-- The log and the report -----------------------------------------------------------------------------

select matches(pg_temp.as_account(:'k_id', format(
  'select api.act(%L, ''dismiss'', ''Check'')::text', jsonb_build_object('case_id', :'c_id'))),
  '^[0-9]+$', 'the keeper closes the case');
select is(pg_temp.found_by(:'ad_id'), '{}'::text[], 'and the log shows an admin nothing of it');

insert into identity.active_days (account_id, day)
select x.id, (now() at time zone 'America/Chicago')::date
from unnest(array[:'v_id', :'w_id', :'r_id', :'k_id']::uuid[]) x (id) on conflict do nothing;
select date_trunc('week', now() at time zone 'America/Chicago')::date as day \gset monday_
select results_eq(
  format('select r.measure, r.value, r.total from ops.weekly_report(%L) r order by 1', :'monday_day'),
  $$ values ('active_members', 1::bigint, null::bigint), ('cases_closed_within_24h', 0, 0),
            ('member_posts', 0, 1), ('new_members', 2, null) $$,
  'the weekly report counts the members, and no robot, post or case of theirs');

-- Cases that nobody has decided when the accounts go, outside their group too: a post to
-- everyone, a message, a profile, and one that the screening opens.
select pg_temp.as_account(:'k_id', format('select api.report(''post'', %L, ''spam'')::text', :'w_open_post')) as a,
  pg_temp.as_account(:'r_id', format('select api.report(''profile'', %L, ''spam'')::text', :'w_actor')) as b,
  pg_temp.as_account(:'r_id', format('select api.report(''message'', %L, ''spam'')::text',
    (select m.message_id from messaging.messages m where m.conversation_id = :'w_conv'))) as c \gset rep_
select moderation.screening_case('comment', :'w_comment', false) as _ \gset
select is((select count(*) from moderation.cases c where c.robot and c.state = 'open'), 4::bigint,
  'fixture: four cases about robots are open');

select case_id as id from moderation.cases where subject_id = :'w_actor' \gset p_
-- A line that no account wrote, as the automatic checks do.
insert into moderation.actions (scope_kind, action, subject_type, subject_id, note, case_id)
values ('global', 'hide', 'profile', :'w_actor', 'Check', :'p_id');

-- And something the keeper decided without a case.
select matches(pg_temp.as_account(:'k_id', format(
    'select api.act(%L, ''hide'', ''Check'')::text',
    jsonb_build_object('subject_type', 'post', 'subject_id', :'w_post'))),
  '^[0-9]+$', 'the keeper hides a post that nobody reported');

-- When the accounts go, by either way out, what they leave stays out of sight, or going back
-- would show it.
select identity.request_deletion(:'k_id') as _ \gset
update identity.accounts set purge_at = now() - interval '1 hour' where account_id = :'k_id';
select kernel.purge_account(:'k_id') as _ \gset
delete from auth.users where id in (:'w_id', :'r_id', :'k_id');
select is((select count(*) from identity.robots), 0::bigint,
  'deleting the robots'' accounts takes them off the list');
select is(pg_temp.found_by(:'v_id'), '{}'::text[], 'a member still finds nothing of theirs');
select is(pg_temp.found_by(:'ad_id'), '{}'::text[], 'nor does an admin, in the log or elsewhere');
select is(pg_temp.as_account(:'ad_id', 'select count(*)::text from api.list_queue(''global'', null)'),
  '0', 'the cases they leave are in no queue');
select is(pg_temp.as_account(:'ad_id', format(
    'select api.act(%L, ''hide'', ''x'')::text', jsonb_build_object('case_id', :'p_id'))),
  'error: kv:not_found', 'and can''t be acted on');

select ok(
  (select bool_and(has_function_privilege('service_role', f, 'execute')
     and not has_function_privilege('authenticated', f, 'execute')
     and not has_function_privilege('anon', f, 'execute'))
   from unnest(array['identity.is_robot(uuid)', 'actors.hidden_robot(uuid,uuid)',
     'groups.is_robots(uuid)', 'groups.hidden_from(uuid,uuid)']) f),
  'the server can ask who is a robot, and nobody else can');

select set_eq(
  $$ select p.oid::regprocedure::text from pg_proc p
     where p.pronamespace = 'api'::regnamespace and p.provolatile <> 'v'
       and has_function_privilege('authenticated', p.oid, 'execute') $$,
  $$ select fn from checked union select fn from personal $$,
  'every api function that reads is checked here, or listed as showing nobody else');

select * from finish();
rollback;
