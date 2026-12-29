-- 0163: what the robots do together (join, going, report) works by the app's own rules, and
-- what a try leaves behind is put right.
begin;
select plan(19);

select ops.robots_every(15) as _ \gset
select tests.make_account() as w, tests.make_account() as r, tests.make_account() as k \gset
select ops.enroll_robots(:'w', :'r', :'k') as id \gset g_
select actors.actor_of(:'r') as actor \gset r_
select tests.make_member() as id \gset m_

-- Joining -----------------------------------------------------------------------------------------

select tests.set_member(:'r');
select lives_ok(format('select api.leave(%L)', :'g_id'), 'the reader leaves the robots'' group');
select is(api."join"(:'g_id'), 'requested', 'and asks to come back');
select is((select my_role from api.get_group(:'g_id')), null, 'it is not in yet');
select tests.set_member(:'k');
select request_id as id from api.list_join_requests(:'g_id') where actor_id = :'r_actor' \gset q_
select lives_ok(format('select api.decide_join_request(%L, true)', :'q_id'), 'the keeper lets it in');
select tests.set_member(:'r');
select is((select my_role from api.get_group(:'g_id')), 'member', 'and it is in');

select api.leave(:'g_id') as _ \gset
select tests.reset_role();
select ops.robots() as _ \gset
select is(
  (select array_agg(m.role order by m.role) from groups.memberships m where m.group_id = :'g_id'),
  '{member,member,owner}'::text[], 'one that never got back in is put back by the next run');
select tests.set_member(:'m_id');
select throws_ok(format('select api."join"(%L)', :'g_id'), 'P0001', 'kv:not_found',
  'the group is still nobody else''s');

-- Going ---------------------------------------------------------------------------------------------

select tests.set_member(:'w');
select event_id as id, post_id as post from api.create_event(jsonb_build_object(
  'group', :'g_id', 'content_language', 'en', 'title', 'Robot check.', 'time_zone', 'America/Chicago',
  'starts_at', now() + interval '7 days', 'mode', 'online',
  'online_url', 'https://example.com/robot-check')) \gset e_
select tests.set_member(:'r');
select is(api.set_going(:'e_id', true), 1, 'the reader goes to the writer''s event');
select tests.set_member(:'w');
select is((select going_count from api.get_event(:'e_id')), 1, 'the writer sees one person going');
select api.cancel_event(:'e_id') as _ \gset
select throws_ok(format('select api.delete_post(%L)', :'e_post'), 'P0001', 'kv:invalid',
  'which can''t be deleted yet, so the clearing does it');

-- Reporting -----------------------------------------------------------------------------------------

select post_id as id from api.create_post(acting_as => actors.actor_of(:'w'),
  content_language => 'en', text => 'Stays', "group" => :'g_id') \gset s_
select post_id as id from api.create_post(acting_as => actors.actor_of(:'w'),
  content_language => 'en', text => 'Robot check.', "group" => :'g_id') \gset p_
select tests.set_member(:'r');
select api.report('post', :'p_id', 'spam') as _ \gset
select api.report('post', :'s_id', 'spam') as _ \gset
select tests.set_member(:'k');
select case_id as id from api.list_queue('group', :'g_id') where subject_id = :'p_id' \gset c_
select isnt(api.act(jsonb_build_object('case_id', :'c_id'), 'hide', 'Robot check.'), null,
  'the keeper finds the report and hides the post');
select tests.set_member(:'r');
select is((select count(*) from api.get_post(:'p_id') p where p.post_id is not null), 0::bigint,
  'and the reader no longer sees it');
select tests.set_member(:'w');
select lives_ok(format('select api.delete_post(%L)', :'p_id'), 'its writer can still delete it');
select tests.reset_role();

-- Clearing away ---------------------------------------------------------------------------------------

select tests.set_member(:'m_id');
select event_id as id from api.create_event(jsonb_build_object(
  'content_language', 'en', 'title', 'Mine', 'time_zone', 'America/Chicago',
  'starts_at', now() + interval '7 days', 'mode', 'online',
  'online_url', 'https://example.com/mine')) \gset mine_
select tests.reset_role();
insert into moderation.cases (subject_type, subject_id, scope_kind, scope_id)
select 'post', e.post_id, 'global', null from events.events e where e.event_id = :'mine_id';
select ops.robots_tidy() as n \gset young_
select is(:'young_n'::integer, 0, 'nothing of today''s is cleared');
update events.events set created_at = now() - interval '21 hours';
update content.posts p set created_at = now() - interval '21 hours'
  -- An event's post that is older than the post that stays is still not the one that stays.
  - case when p.subject_type is null then interval '0' else interval '1 minute' end;
update moderation.cases set opened_at = now() - interval '21 hours';
select ops.robots_tidy() as n \gset old_
select is(:'old_n'::integer, 4, 'then the event, its post, the open report and the reported post go');
select is((select count(*) from moderation.hidden_subjects h where h.subject_id = :'p_id'), 0::bigint,
  'with the note that one of them was hidden');
select is((select count(*) from events.events e where e.event_id = :'mine_id'), 1::bigint,
  'a member''s event stays');
select is(
  (select array_agg(c.robot::text || ':' || c.state order by c.state) from moderation.cases c),
  '{false:open,true:resolved}'::text[], 'and so do what was decided and a report about a member');
select is((select count(*) from content.posts p where p.post_id = :'s_id'), 1::bigint,
  'and the post that stays');

select * from finish();
rollback;
