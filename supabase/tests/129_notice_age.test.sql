-- 0098: an event delivered more than notifications.max_event_age_hours after it
-- was emitted makes a notice only when it still matters: a decided claim, a
-- claim or a join request still waiting, a change to an event still ahead.
begin;
select plan(24);
-- The events here are years ahead.
update kernel.config set value = '36500' where key = 'events.max_days_ahead';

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
-- The newest event of a kind, made `hours` old.
create function pg_temp.aged(kind text, hours integer) returns bigint language sql as $$
  update kernel.domain_events set created_at = now() - make_interval(hours => aged.hours)
  where id = (select max(id) from kernel.domain_events where event_type = aged.kind)
  returning id $$;
-- Deliver an event as the server: rows created, or the error.
create function pg_temp.deliver(event bigint) returns text language sql as $$
  select pg_temp.as_account(null, format('select api.deliver_notifications(%s)::text', event)) $$;
create function pg_temp.follow(account uuid, followee uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select api.unfollow(%L)::text', followee));
  select pg_temp.as_account(account, format('select api.follow(%L)::text', followee)) $$;
create function pg_temp.join(account uuid, grp uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select api.join(%L)', grp)) $$;
create function pg_temp.mk(account uuid, title text) returns uuid language sql as $$
  select pg_temp.as_account(account, format('select event_id::text from api.create_event(%L)',
    jsonb_build_object('title', title, 'starts_at', '2030-01-10T18:00:00-06:00',
      'time_zone', 'America/Chicago', 'mode', 'in_person', 'place', 'Hall',
      'content_language', 'en')))::uuid $$;

select is(kernel.config('notifications.max_event_age_hours'), '24'::jsonb, 'the age is 24 hours');

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset c_
select tests.make_member() as id \gset mod_
insert into identity.roles (account_id, role) values (:'mod_id', 'moderator');
select actors.actor_of(:'a_id') as id \gset aa_
select actors.actor_of(:'b_id') as id \gset ba_

-- Activity ---------------------------------------------------------------------------------
select pg_temp.follow(:'b_id', :'aa_id') as x \gset ignored_
select is(pg_temp.deliver(pg_temp.aged('follow.created', 25)), '0', 'a follow from yesterday makes no notice');
select is(pg_temp.deliver(pg_temp.aged('follow.created', 21 * 24)), '0', 'nor one from three weeks ago');
select pg_temp.follow(:'b_id', :'aa_id') as x \gset ignored_
select is(pg_temp.deliver(pg_temp.aged('follow.created', 23)), '1', 'one from 23 hours ago does');
select pg_temp.follow(:'b_id', :'aa_id') as x \gset ignored_
select pg_temp.follow(:'c_id', :'aa_id') as x \gset ignored_
select is(pg_temp.deliver(pg_temp.aged('follow.created', 0)), '1', 'and a fresh one does');

select pg_temp.as_account(:'a_id', format('select post_id::text from api.create_post(
  acting_as => %L, content_language => ''en'', text => ''Hello'')', :'aa_id')) as id \gset p_
select pg_temp.as_account(:'b_id', format('select comment_id::text from api.add_comment(
  post => %L, text => ''Nice'', acting_as => %L)', :'p_id', :'ba_id')) as x \gset ignored_
select is(pg_temp.deliver(pg_temp.aged('comment.created', 25)), '0', 'an old comment makes no notice');
select is(pg_temp.deliver(pg_temp.aged('comment.created', 1)), '1', 'a recent one does');
select pg_temp.as_account(:'b_id', format('select api.open_direct(%L)::text', :'aa_id')) as id \gset conv_
select pg_temp.as_account(:'b_id', format('select api.send(%L, ''Hi'')::text', :'conv_id')) as x \gset ignored_
select is(pg_temp.deliver(pg_temp.aged('message.sent', 25)), '0', 'an old message makes no notice');
select is(pg_temp.deliver(pg_temp.aged('message.sent', 1)), '1', 'a recent one does');

-- What waits for an answer --------------------------------------------------------------------
insert into groups.groups (name, visibility, join_policy)
values ('Porch Talk', 'public', 'approval') returning group_id as id \gset grp_
insert into groups.memberships (group_id, actor_id, role) values (:'grp_id', :'aa_id', 'owner');
select pg_temp.join(:'b_id', :'grp_id') as x \gset ignored_
select is(pg_temp.deliver(pg_temp.aged('group.join_requested', 25)), '1',
  'an old join request still waiting tells the organizer');
select pg_temp.join(:'c_id', :'grp_id') as x \gset ignored_
update groups.join_requests set state = 'declined', decided_at = now() where actor_id = actors.actor_of(:'c_id');
select is(pg_temp.deliver(pg_temp.aged('group.join_requested', 25)), '0', 'one already answered does not');

select actors.upsert_organization('t', 'museum', 'Hall', null, 'music') as id \gset page_
select pg_temp.as_account(:'b_id', format('select api.submit_claim(%L, ''I run it'', ''{}'')::text', :'page_id')) as id \gset claim_
select is(pg_temp.deliver(pg_temp.aged('claim.submitted', 25)), '1',
  'an old claim still waiting tells the moderator');
select pg_temp.as_account(:'c_id', format('select api.submit_claim(%L, ''I do'', ''{}'')::text', :'page_id')) as id \gset late_
select pg_temp.as_account(:'mod_id', format('select ''ok'' from (select api.decide_claim(%L, true, null)) x',
  :'claim_id')) as x \gset ignored_
select is(pg_temp.deliver(pg_temp.aged('claim.submitted', 25)), '0', 'one already decided does not');
update kernel.domain_events set created_at = now() - interval '21 days' where event_type = 'claim.decided';
select is((select string_agg(pg_temp.deliver(e.id), ',') from kernel.domain_events e
           where e.event_type = 'claim.decided'), '1,1', 'both claimants hear the decision, however late');

-- Events ---------------------------------------------------------------------------------------
select pg_temp.mk(:'a_id', 'Dance') as id \gset ev_
select pg_temp.as_account(:'b_id', format('select api.set_going(%L, true)::text', :'ev_id')) as x \gset ignored_
select pg_temp.as_account(:'a_id', format('select state from api.update_event(%L, ''{"place": "Barn"}'')',
  :'ev_id')) as x \gset ignored_
select is(pg_temp.deliver(pg_temp.aged('event.changed', 25)), '1',
  'an old change to an event still ahead tells who is going');
select pg_temp.as_account(:'a_id', format('select ''ok'' from (select api.cancel_event(%L)) x', :'ev_id')) as x \gset ignored_
select is(pg_temp.deliver(pg_temp.aged('event.cancelled', 25)), '1', 'and so does an old cancel');
select pg_temp.mk(:'a_id', 'Supper') as id \gset past_
select pg_temp.as_account(:'b_id', format('select api.set_going(%L, true)::text', :'past_id')) as x \gset ignored_
select pg_temp.as_account(:'a_id', format('select ''ok'' from (select api.cancel_event(%L)) x', :'past_id')) as x \gset ignored_
update events.events set starts_at = now() - interval '1 hour' where event_id = :'past_id';
select is(pg_temp.deliver(pg_temp.aged('event.cancelled', 25)), '0', 'not once the event''s start has passed');

-- The setting and the outbox ----------------------------------------------------------------------
update kernel.config set value = '48' where key = 'notifications.max_event_age_hours';
select pg_temp.follow(:'c_id', :'ba_id') as x \gset ignored_
select is(pg_temp.deliver(pg_temp.aged('follow.created', 25)), '1', 'the age is read from the setting');
update kernel.config set value = '0' where key = 'notifications.max_event_age_hours';
select pg_temp.follow(:'a_id', :'ba_id') as x \gset ignored_
select is(pg_temp.deliver(pg_temp.aged('follow.created', 0)), '1', 'which is never under an hour');
update kernel.config set value = '2000000000' where key = 'notifications.max_event_age_hours';
select pg_temp.follow(:'mod_id', :'aa_id') as x \gset ignored_
select is(pg_temp.deliver(pg_temp.aged('follow.created', 21 * 24)), '1',
  'nor over ten years, so a very large one means no limit');
update kernel.config set value = '24' where key = 'notifications.max_event_age_hours';

-- The dispatcher's own steps, on one old event that makes no notice.
select pg_temp.follow(:'mod_id', :'ba_id') as x \gset ignored_
select pg_temp.aged('follow.created', 25) as id \gset old_
update kernel.domain_events set delivered_at = now() where id <> :old_id and delivered_at is null;
select is(pg_temp.as_account(null, 'select string_agg(id::text, '','') from api.outbox_claim()'), :'old_id',
  'an old event is still claimed');
select is(pg_temp.deliver(:old_id), '0', 'delivering it answers with no notice');
select is(pg_temp.as_account(null, format('select api.outbox_delivered(array[%s]::bigint[])::text', :old_id)), '1',
  'and it is marked delivered');
select isnt((select delivered_at from kernel.domain_events where id = :old_id), null, 'in the outbox');

select * from finish();
rollback;
