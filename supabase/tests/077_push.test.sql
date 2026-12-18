-- K71: push delivery. An inbox row is queued for push when its recipient has
-- a device; send-push claims the queue with the recipient's language, tokens
-- and the names the text needs, reports what Expo did, and records receipts,
-- which remove dead tokens. A deletion request forgets the account's
-- devices. A claim also drops pushes from someone hidden since, past the
-- maximum age, or for a group no longer active; a run can hand back pushes it
-- did not send, but only while its claim still holds the lease. Only the
-- server calls any of it.
begin;
select plan(68);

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

create function pg_temp.as_anon(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_anon();
  execute sql into result;
  perform tests.reset_role();
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

create function pg_temp.claimed() returns text
language sql as $$
  select pg_temp.as_account(null, 'select count(*)::text from api.push_claim()')
$$;

create function pg_temp.notify(account uuid, actor uuid, type text, s_type text, s_id uuid)
returns uuid
language sql as $$
  insert into notifications.notifications (recipient_account_id, type, actor_id, subject_type, subject_id)
  values (account, type, actor, s_type, s_id) returning notification_id
$$;

create function pg_temp.deliver(event bigint) returns text
language sql as $$
  select pg_temp.as_account(null, format('select api.deliver_notifications(%s)::text', event))
$$;

-- Each claimed row as type/lang/tokens/params, or the error.
create function pg_temp.claim() returns text
language sql as $$
  select pg_temp.as_account(null,
    'select coalesce(string_agg(type || ''/'' || coalesce(lang, ''-'') || ''/''
       || array_to_string(tokens, '','') || ''/'' || params::text, '' '' order by type), '''')
     from api.push_claim()')
$$;

create function pg_temp.queued(account uuid) returns integer
language sql as $$
  select count(*)::integer from notifications.push_queue q
  join notifications.notifications n using (notification_id)
  where n.recipient_account_id = account
$$;

create function pg_temp.follow(account uuid, followee uuid) returns bigint
language sql as $$
  select pg_temp.as_account(account, format('select api.unfollow(%L)::text', followee));
  select pg_temp.as_account(account, format('select api.follow(%L)::text', followee));
  select max(e.id) from kernel.domain_events e where e.event_type = 'follow.created'
$$;

select tests.make_member() as a_id, tests.make_member() as b_id, tests.make_member() as c_id,
  tests.make_member() as d_id \gset
select actors.actor_of(:'a_id') as aa_id, actors.actor_of(:'b_id') as ba_id,
  actors.actor_of(:'c_id') as ca_id, actors.actor_of(:'d_id') as da_id \gset
update actors.member_profiles set display_name = 'Bee' where actor_id = :'ba_id';

-- Queueing ------------------------------------------------------------------------------

select is(pg_temp.as_account(:'a_id',
  'select api.register_push_token(''ExponentPushToken[a1]'', ''ios'')::text'), '',
  'a member registers a device');
select is(pg_temp.deliver(pg_temp.follow(:'b_id', :'aa_id')), '1', 'b follows a');
select is(pg_temp.queued(:'a_id'), 1, 'the new row is queued for push');
select is(pg_temp.deliver(pg_temp.follow(:'b_id', :'ca_id')), '1', 'b follows c');
select is(pg_temp.queued(:'c_id'), 0, 'a recipient with no device queues nothing');

-- Claiming --------------------------------------------------------------------------------

select is(pg_temp.as_account(:'a_id', 'select count(*)::text from api.push_claim()'),
  'permission denied for function push_claim', 'a member cannot claim pushes');
select is(pg_temp.claim(), 'new_follower/-/ExponentPushToken[a1]/{"name": "Bee"}',
  'the server claims it: type, no saved language, the tokens and the actor''s name');
select is(pg_temp.claim(), '', 'a claimed row is leased, so a second claim takes nothing');
select is(pg_temp.queued(:'a_id'), 1, 'the row stays queued until the run reports');

update notifications.push_queue set leased_until = now() - interval '1 second';
update identity.accounts set ui_language = 'fr' where account_id = :'a_id';
select pg_temp.as_account(null, 'select queued_at::text from api.push_claim()') as at \gset q1_
update notifications.push_queue set leased_until = now() - interval '1 second';
select is(pg_temp.as_account(null, 'select lang || '' '' || data::text from api.push_claim()'),
  'fr ' || jsonb_build_object('type', 'new_follower', 'subject_id', :'aa_id'::uuid,
    'subject_type', 'actor', 'actor_id', :'ba_id'::uuid, 'notification_id',
    (select notification_id from notifications.notifications where recipient_account_id = :'a_id'))::text,
  'with the saved language and the ids the app opens (the follower too), no text');
select lease_token as l1 from notifications.push_queue
join notifications.notifications using (notification_id)
where recipient_account_id = :'a_id' \gset

-- Reporting ---------------------------------------------------------------------------------

select notification_id as an_id from notifications.notifications
where recipient_account_id = :'a_id' \gset
select is(pg_temp.deliver(pg_temp.follow(:'b_id', :'aa_id')), '0', 'b follows a again (folded)');
select is(pg_temp.as_account(null, format(
  'select api.push_done(jsonb_build_object(''lease'', %L, ''sent'', jsonb_build_array(
     jsonb_build_object(''notification_id'', %L, ''queued_at'', %L))))::text',
  :'l1', :'an_id', :'q1_at')), '0',
  'the run reports the push it sent');
select is(pg_temp.queued(:'a_id'), 1, 'a row folded again since the claim stays queued');
select is(pg_temp.claim(), 'new_follower/fr/ExponentPushToken[a1]/{"name": "Bee"}',
  'and its lease is dropped, so it goes again');
select is(pg_temp.as_account(null, format(
  'select api.push_done(jsonb_build_object(
     ''sent'', jsonb_build_array(jsonb_build_object(''notification_id'', %L, ''queued_at'', %L)),
     ''tickets'', jsonb_build_array(jsonb_build_object(''ticket_id'', ''tk-1'', ''token'', ''ExponentPushToken[a1]'')),
     ''dead'', jsonb_build_array(''ExponentPushToken[gone]'')))::text',
  :'an_id', (select queued_at from notifications.push_queue where notification_id = :'an_id'))),
  '0', 'a report with a ticket and an unknown dead token');
select is(pg_temp.queued(:'a_id'), 0, 'the sent row leaves the queue');
select pg_temp.as_account(:'a_id', format('select api.mark_seen(%L)::text', :'an_id'));
select is(pg_temp.queued(:'a_id'), 0, 'marking it seen queues nothing');
select is((select token from notifications.push_tickets where ticket_id = 'tk-1'),
  'ExponentPushToken[a1]', 'the ticket waits for its receipt');

-- Rows that will never go -------------------------------------------------------------------

select pg_temp.as_account(:'a_id', 'select api.set_preference(''new_follower'', false)::text');
update notifications.notifications set seen_at = now() where recipient_account_id = :'a_id';
insert into notifications.notifications (recipient_account_id, type, actor_id, subject_type, subject_id)
values (:'a_id', 'new_follower', :'da_id', 'actor', :'aa_id');
select is(pg_temp.queued(:'a_id'), 1, 'a row is queued');
select is(pg_temp.claim(), '', 'but a type switched off since is not pushed');
select is(pg_temp.queued(:'a_id'), 0, 'and leaves the queue');
select pg_temp.as_account(:'a_id', 'select api.set_preference(''new_follower'', true)::text');

insert into groups.groups (name, visibility, join_policy) values ('Fiddlers', 'private', 'approval')
returning group_id as g_id \gset
insert into notifications.notifications (recipient_account_id, type, actor_id, subject_type, subject_id)
values (:'a_id', 'join_request', :'ba_id', 'group', :'g_id');
select is(pg_temp.claim(), 'join_request/fr/ExponentPushToken[a1]/{"name": "Bee", "group": "Fiddlers"}',
  'a join request names the group too');

-- Receipts ------------------------------------------------------------------------------------

select is(pg_temp.as_account(null, 'select array_length(api.push_receipts_due(), 1)::text'), '',
  'a fresh ticket is not due yet');
update notifications.push_tickets set sent_at = now() - interval '20 minutes';
insert into notifications.push_tickets (ticket_id, token, sent_at)
values ('tk-old', 'ExponentPushToken[a1]', now() - interval '2 days');
select is(pg_temp.as_account(null, 'select array_to_string(api.push_receipts_due(), '','')'), 'tk-1',
  'after the delay it is due; one past the keep time is dropped');
select is(pg_temp.as_account(:'a_id', 'select api.record_receipts(''[]'')::text'),
  'permission denied for function record_receipts', 'a member cannot record receipts');
select is(pg_temp.as_account(null,
  'select api.record_receipts(''[{"ticket_id": "tk-1", "status": "error", "error": "DeviceNotRegistered"}]'')::text'),
  '1', 'a receipt saying the device is not registered removes its token');
select ok(not exists (select from notifications.push_tokens where account_id = :'a_id')
          and not exists (select from notifications.push_tickets),
  'the token and the ticket are gone');

-- Deletion --------------------------------------------------------------------------------------

select pg_temp.as_account(:'d_id', 'select api.register_push_token(''ExponentPushToken[d1]'', ''android'')::text');
insert into notifications.notifications (recipient_account_id, type, actor_id, subject_type, subject_id)
values (:'d_id', 'new_follower', :'ba_id', 'actor', :'da_id');
select kernel.emit('follow.created', '{}') as id \gset other_
select is(pg_temp.as_account(null, format('select api.drop_push_tokens(%s)::text', :other_id)), '0',
  'another event forgets nothing');
select identity.advance(:'d_id', 'request_deletion');
select max(id) as id from kernel.domain_events where event_type = 'account.deletion_requested' \gset del_
select is(pg_temp.claim(), '', 'a recipient whose deletion is pending gets no push');
select is(pg_temp.queued(:'d_id'), 0, 'and the row leaves the queue');
select is(pg_temp.as_account(null, format('select api.drop_push_tokens(%s)::text', :del_id)), '1',
  'a deletion request forgets the account''s devices');
select ok(not exists (select from notifications.push_tokens where account_id = :'d_id'),
  'so its token is gone');

-- Review fixes -----------------------------------------------------------------------------

select tests.make_member() as e_id, tests.make_member() as f_id, tests.make_member() as g_id \gset
select actors.actor_of(:'e_id') as ea_id, actors.actor_of(:'f_id') as fa_id,
  actors.actor_of(:'g_id') as ga_id \gset

select is(array[
    pg_temp.as_account(:'e_id', 'select api.register_push_token(''not-a-token'', ''ios'')::text'),
    pg_temp.as_account(:'e_id',
      'select api.register_push_token(''ExponentPushToken[a b]'', ''ios'')::text')],
  array['kv:invalid', 'kv:invalid'], 'only Expo push tokens can be registered');
select is(pg_temp.as_account(:'e_id',
    'select api.register_push_token(''ExpoPushToken[e1]'', ''ios'')::text'), '',
  'both spellings of an Expo token are taken');
select throws_ok(format(
    'insert into notifications.push_tokens (token, account_id, platform) values (%L, %L, %L)',
    'bad token', :'e_id', 'ios'),
  '23514', null, 'the table refuses any other token');

select pg_temp.notify(:'e_id', :'fa_id', 'new_follower', 'actor', :'ea_id') as en_id \gset
select is(pg_temp.claimed(), '1', 'a run claims a push');
select lease_token as le from notifications.push_queue where notification_id = :'en_id' \gset
select is(pg_temp.as_account(null, format(
  'select api.push_done(jsonb_build_object(''lease'', %L,
     ''release'', jsonb_build_array(%L, ''not-an-id'', 7)))::text',
  :'le', :'en_id')), '0', 'and hands it back unsent (malformed ids are skipped)');
select is(pg_temp.claimed(), '1', 'so the next run takes it at once, not when the lease ends');
select is(pg_temp.as_account(null, format(
  'select api.push_done(jsonb_build_object(
     ''sent'', jsonb_build_array(jsonb_build_object(''notification_id'', %L, ''queued_at'', %L), 7),
     ''tickets'', jsonb_build_array(
       jsonb_build_object(''ticket_id'', ''not a ticket!'', ''token'', ''ExpoPushToken[e1]''),
       jsonb_build_object(''ticket_id'', ''tk-e'', ''token'', ''ExpoPushToken[e1]''), ''nope'')))::text',
  :'en_id', (select queued_at from notifications.push_queue where notification_id = :'en_id'))),
  '0', 'a report with malformed entries is taken, not refused');
select is(array(select ticket_id from notifications.push_tickets), array['tk-e'],
  'only the well-formed ticket is kept');
select is(pg_temp.queued(:'e_id'), 0, 'and the sent row left the queue');

select pg_temp.notify(:'e_id', :'fa_id', 'new_follower', 'actor', :'ea_id') as en2_id \gset
select pg_temp.as_account(:'e_id', format('select api.block(%L)::text', :'fa_id'));
select is(pg_temp.claimed(), '0', 'a push from someone the recipient blocked after it was made goes nowhere');
select is(pg_temp.queued(:'e_id'), 0, 'and leaves the queue');
select pg_temp.notify(:'e_id', :'ga_id', 'new_follower', 'actor', :'ea_id') as en3_id \gset
select pg_temp.as_account(:'e_id', format('select api.mute(%L)::text', :'ga_id'));
select is(pg_temp.claimed(), '0', 'nor one from someone muted since');
select pg_temp.as_account(:'e_id', format('select api.unmute(%L)::text', :'ga_id'));

select pg_temp.notify(:'e_id', :'ga_id', 'reply', 'post', gen_random_uuid()) as en4_id \gset
update notifications.push_queue set queued_at = now() - interval '61 minutes'
where notification_id = :'en4_id';
select is(pg_temp.claimed(), '0', 'a push older than push_max_age_minutes is not sent');
select is(pg_temp.queued(:'e_id'), 0, 'and leaves the queue (the inbox keeps the row)');

insert into groups.groups (name, visibility, join_policy, state)
values ('Gone', 'private', 'approval', 'deleted') returning group_id as gone_id \gset
select pg_temp.notify(:'e_id', :'ga_id', 'join_request', 'group', :'gone_id') as en5_id \gset
select is(pg_temp.claimed(), '0', 'a join request for a deleted group is not sent');
select is(pg_temp.queued(:'e_id'), 0, 'and leaves the queue');

select pg_temp.as_account(:'f_id', 'select api.register_push_token(''ExpoPushToken[f1]'', ''android'')::text');
select pg_temp.notify(:'f_id', :'ga_id', 'new_follower', 'actor', :'fa_id') as fn_id \gset
select identity.advance(:'f_id', 'suspend');
select is(pg_temp.claimed(), '0', 'a suspended recipient gets no push');
select is(pg_temp.queued(:'f_id'), 0, 'and the row leaves the queue');

select is(array[
    pg_temp.as_account(:'e_id', 'select api.push_done(''{}'')::text'),
    pg_temp.as_account(:'e_id', 'select api.push_receipts_due()::text'),
    pg_temp.as_account(:'e_id', 'select api.drop_push_tokens(1)::text'),
    pg_temp.as_anon('select api.push_claim()::text'),
    pg_temp.as_anon('select api.push_done(''{}'')::text'),
    pg_temp.as_anon('select api.push_receipts_due()::text'),
    pg_temp.as_anon('select api.record_receipts(''[]'')::text'),
    pg_temp.as_anon('select api.drop_push_tokens(1)::text')],
  array['permission denied for function push_done', 'permission denied for function push_receipts_due',
        'permission denied for function drop_push_tokens', 'permission denied for function push_claim',
        'permission denied for function push_done', 'permission denied for function push_receipts_due',
        'permission denied for function record_receipts', 'permission denied for function drop_push_tokens'],
  'members and visitors cannot report, read receipts or drop devices');

-- A late run cannot free another run's lease -------------------------------------------

select pg_temp.as_account(:'g_id', 'select api.register_push_token(''ExpoPushToken[g1]'', ''ios'')::text');
select pg_temp.notify(:'g_id', :'fa_id', 'new_follower', 'actor', :'ga_id') as gn_id \gset
select is(pg_temp.as_account(null, 'select count(distinct lease)::text from api.push_claim()'), '1',
  'a claim returns its lease token');
select lease_token as old_lease from notifications.push_queue where notification_id = :'gn_id' \gset
update notifications.push_queue set leased_until = now() - interval '1 second'
where notification_id = :'gn_id';
select is(pg_temp.claimed(), '1', 'once the lease ends, a second run claims the push');
select lease_token as new_lease from notifications.push_queue where notification_id = :'gn_id' \gset
update notifications.notifications set created_at = clock_timestamp() where notification_id = :'gn_id';
select is(pg_temp.as_account(null, format(
  'select api.push_done(jsonb_build_object(''lease'', %L,
     ''release'', jsonb_build_array(%L),
     ''sent'', jsonb_build_array(jsonb_build_object(''notification_id'', %L, ''queued_at'', %L))))::text',
  :'old_lease', :'gn_id', :'gn_id', now() - interval '1 hour')), '0',
  'the first run, late, reports with its old lease');
select ok((select leased_until > now() and lease_token = :'new_lease'
           from notifications.push_queue where notification_id = :'gn_id'),
  'which leaves the second run''s lease in place (release and a folded sent row alike)');
select is(pg_temp.claimed(), '0', 'so no third run takes the push meanwhile');
select is(pg_temp.as_account(null, format(
  'select api.push_done(jsonb_build_object(''lease'', %L, ''release'', jsonb_build_array(%L)))::text',
  :'new_lease', :'gn_id')), '0', 'the second run hands it back with its own lease');
select is(pg_temp.claimed(), '1', 'and the next run takes it at once');
update notifications.push_queue set leased_until = now() - interval '1 second'
where notification_id = :'gn_id';
select is(pg_temp.as_account(null, format(
  'select api.push_done(jsonb_build_object(''release'', jsonb_build_array(%L)))::text', :'gn_id')),
  '0', 'a report without a lease drops no lease');
select ok((select lease_token is not null from notifications.push_queue where notification_id = :'gn_id'),
  'so the row keeps the last claim''s token until the next claim');

-- A malformed report is skipped, not refused ------------------------------------------------

select is(pg_temp.as_account(null,
  'select api.push_done(''{"sent": {"a": 1}, "release": "x", "tickets": 5, "dead": null, "lease": 3}'')::text'),
  '0', 'fields that are not arrays are skipped');
select queued_at::text as gq from notifications.push_queue where notification_id = :'gn_id' \gset
select is(pg_temp.as_account(null, format(
  'select api.push_done(jsonb_build_object(''sent'', jsonb_build_array(
     jsonb_build_object(''notification_id'', %L, ''queued_at'', ''not a time''),
     jsonb_build_object(''notification_id'', %L, ''queued_at'', ''2026-13-45''))))::text',
  :'gn_id', :'gn_id')), '0', 'an unparsable queued_at is skipped');
select is(pg_temp.queued(:'g_id'), 1, 'and the row stays queued');

-- Receipts Expo never answers do not block newer ones --------------------------------------

insert into notifications.push_tickets (ticket_id, token, sent_at)
select format('r%s', lpad(i::text, 4, '0')), 'ExpoPushToken[g1]',
  now() - interval '2 hours' + make_interval(secs => i)
from generate_series(1, 1001) i;
select is(pg_temp.as_account(null,
  'select (array_length(ids, 1) || '' '' || (''r1001'' = any(ids)))::text
   from (select api.push_receipts_due() as ids) x'), '1000 false',
  'at most 1000 tickets are due at once, oldest first');
select is(pg_temp.as_account(null,
  'select (''r1001'' = any(ids))::text from (select api.push_receipts_due() as ids) x'), 'true',
  'tickets handed out before go after those never handed out, so the newest is read next');
delete from notifications.push_tickets where ticket_id ~ '^r[0-9]{4}$';

select is(notifications.push_tick(), null, 'the push tick is a no-op until configured');
select ok(pg_get_functiondef('notifications.push_tick()'::regprocedure) ~ '/send-push',
  'and calls send-push');
select ok(not has_function_privilege('authenticated', 'notifications.push_tick()', 'execute'),
  'only the server may run the tick');

select * from finish();
rollback;
