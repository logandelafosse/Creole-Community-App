-- 0096: an event's announcing post changes with its event. delete_post and
-- edit_post refuse it; update_event, cancel_event and an organizer's hide work
-- as before, and an ordinary post is still its author's to edit or delete.
begin;
select plan(19);

create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  execute sql into result;
  perform tests.reset_role();
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;
create function pg_temp.del(account uuid, post uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select ''ok'' from (select api.delete_post(%L)) x', post)) $$;
create function pg_temp.edit(account uuid, post uuid, patch text) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select state from api.edit_post(post => %L, %s)', post, patch)) $$;
create function pg_temp.mk(account uuid, title text, grp uuid default null) returns uuid
language sql as $$
  select pg_temp.as_account(account, format('select event_id::text from api.create_event(%L)',
    jsonb_build_object('title', title, 'description', 'All welcome.',
      'starts_at', '2030-01-10T18:00:00-06:00', 'time_zone', 'America/Chicago',
      'mode', 'in_person', 'place', 'Hall', 'content_language', 'en', 'group', grp)))::uuid $$;
create function pg_temp.post_of(event uuid) returns uuid language sql as $$
  select post_id from events.events where event_id = post_of.event $$;
create function pg_temp.state_of(account uuid, event uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select state from api.get_event(%L)', event)) $$;
-- Deliver the event.* domain events, as the server; how many notices they made.
create function pg_temp.deliver() returns bigint language plpgsql as $$
declare made bigint;
begin
  select coalesce(sum(notifications.deliver(d.id)), 0) into made
  from kernel.domain_events d where d.event_type like 'event.%';
  return made;
end $$;

select tests.make_member() as id \gset o_
select tests.make_member() as id \gset g_
select pg_temp.mk(:'o_id', 'Dance') as id \gset ev_
select pg_temp.post_of(:'ev_id') as id \gset evp_
select is(pg_temp.as_account(:'g_id', format('select api.set_going(%L, true)::text', :'ev_id')),
  '1', 'a member is going');
select is(pg_temp.as_account(:'o_id', format('select row(mine, subject_type)::text
  from api.get_post(%L)', :'evp_id')), '(t,event)', 'the event''s post is the organizer''s own');

-- The post by itself ---------------------------------------------------------------------
select is(pg_temp.edit(:'o_id', :'evp_id', 'text => ''Changed'''), 'kv:invalid',
  'edit_post refuses new text on it');
select is(pg_temp.edit(:'o_id', :'evp_id', 'content_language => ''es'''), 'kv:invalid',
  'and a new language');
select is(pg_temp.edit(:'g_id', :'evp_id', 'text => ''Changed'''), 'kv:not_found',
  'and anyone else, as for any post');
select is(pg_temp.del(:'o_id', :'evp_id'), 'kv:invalid',
  'delete_post refuses the organizer their event''s post');
select is(pg_temp.del(:'g_id', :'evp_id'), 'kv:not_found', 'and anyone else, as for any post');
select is((select row(state, text, content_language, edited_at)::text from content.posts
           where post_id = :'evp_id'), '(published,,en,)', 'the post is as it was');
select is((select count(*)::integer from content.post_revisions where post_id = :'evp_id'), 0,
  'with no revision');
select is((select count(*)::integer from kernel.domain_events
           where event_type in ('post.deleted', 'post.edited')
             and payload ->> 'post_id' = :'evp_id'), 0, 'and nothing emitted');
select is(pg_temp.state_of(:'g_id', :'ev_id'), 'scheduled', 'the event still opens');

-- The event's own changes ------------------------------------------------------------------
select is(pg_temp.as_account(:'o_id', format(
  'select state from api.update_event(%L, ''{"title": "Big dance"}'')', :'ev_id')),
  'published', 'update_event changes the event and its post');
select is(pg_temp.as_account(:'o_id', format(
  'select ''ok'' from (select api.cancel_event(%L)) x', :'ev_id')), 'ok', 'cancel_event calls it off');
select is((select row(subject_preview ->> 'title', subject_preview ->> 'state')::text
           from content.posts where post_id = :'evp_id'), '("Big dance",cancelled)',
  'the post follows both');
select is(pg_temp.deliver(), 2::bigint, 'the member going is told of the change and the cancel');
select is(pg_temp.state_of(:'g_id', :'ev_id'), 'cancelled', 'and can still open the event');

-- An organizer of the group still hides an event's post.
insert into groups.groups (name, visibility, join_policy)
values ('Dancers', 'public', 'open') returning group_id as id \gset grp_
insert into groups.memberships (group_id, actor_id, role) values
  (:'grp_id', actors.actor_of(:'g_id'), 'owner'), (:'grp_id', actors.actor_of(:'o_id'), 'member');
select pg_temp.post_of(pg_temp.mk(:'o_id', 'Group dance', :'grp_id')) as id \gset gep_
select ok(pg_temp.as_account(:'g_id', format('select api.act(%L, ''hide'', ''off topic'')::text',
    jsonb_build_object('subject_type', 'post', 'subject_id', :'gep_id'))) ~ '^\d+$',
  'a group''s organizer hides an event''s post');

-- An ordinary post -----------------------------------------------------------------------
select pg_temp.as_account(:'o_id', format('select post_id::text from api.create_post(
  acting_as => %L, content_language => ''en'', text => ''Hello'')',
  actors.actor_of(:'o_id'))) as id \gset p_
select is(pg_temp.edit(:'o_id', :'p_id', 'text => ''Hello again'''), 'published',
  'an ordinary post is still edited');
select is(pg_temp.del(:'o_id', :'p_id'), 'ok', 'and deleted by its author');

select * from finish();
rollback;
