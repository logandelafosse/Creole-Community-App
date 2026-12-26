-- K70: notifications.deliver turns events into inbox rows for the right
-- people. It drops a recipient who is the actor, is hidden from the actor,
-- has the type off, or can no longer see the subject (a private group they
-- left); it delivers an event once and folds repeats into an unseen row
-- within the window. Members read only their own inbox and preferences, and
-- no other module calls notifications.
begin;
select plan(66);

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

-- Deliver an event as the server: rows created, or the error.
create function pg_temp.deliver(event bigint) returns text
language sql as $$
  select pg_temp.as_account(null, format('select api.deliver_notifications(%s)::text', event))
$$;

-- The newest event of a kind not delivered yet (null if the action failed).
create function pg_temp.last(kind text) returns bigint
language sql as $$
  select max(e.id) from kernel.domain_events e
  where e.event_type = kind
    and not exists (select from notifications.delivered_events d where d.event_id = e.id)
$$;

-- The types in the member's inbox, newest first, or the error.
create function pg_temp.inbox(account uuid) returns text
language sql as $$
  select pg_temp.as_account(account,
    'select coalesce(string_agg(type, '' '' order by created_at desc, notification_id desc), '''')
     from api.list_notifications()')
$$;

create function pg_temp.prefs(account uuid) returns text
language sql as $$
  select pg_temp.as_account(account,
    'select string_agg(type || ''='' || "on", '','' order by type) from api.get_preferences()')
$$;

create function pg_temp.post(account uuid, grp uuid default null) returns uuid
language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
       text => ''A post'', "group" => %L)', actors.actor_of(account), grp))::uuid
$$;

create function pg_temp.comment(account uuid, post uuid) returns uuid
language sql as $$
  select pg_temp.as_account(account, format(
    'select comment_id::text from api.add_comment(post => %L, text => ''Nice'', acting_as => %L)',
    post, actors.actor_of(account)))::uuid
$$;

-- Follow again (unfollowing first), as the member; the new event.
create function pg_temp.follow(account uuid, followee uuid) returns bigint
language sql as $$
  select pg_temp.as_account(account, format('select api.unfollow(%L)::text', followee));
  select pg_temp.as_account(account, format('select api.follow(%L)::text', followee));
  select pg_temp.last('follow.created')
$$;

-- What the account has of one type: (type, actor, subject_type, subject_id, params).
create function pg_temp.row_of(account uuid, kind text) returns text
language sql as $$
  select string_agg(row(n.type, n.actor_id, n.subject_type, n.subject_id, n.params)::text, ' ')
  from notifications.notifications n
  where n.recipient_account_id = account and n.type = kind
$$;

select tests.make_member() as a_id, tests.make_member() as b_id, tests.make_member() as c_id,
  tests.make_member() as d_id, tests.make_member() as e_id, tests.make_member() as f_id,
  tests.make_member() as g_id, tests.make_member() as x_id, tests.make_account() as z_id \gset
select actors.actor_of(:'a_id') as aa_id, actors.actor_of(:'b_id') as ba_id,
  actors.actor_of(:'c_id') as ca_id, actors.actor_of(:'d_id') as da_id,
  actors.actor_of(:'e_id') as ea_id, actors.actor_of(:'f_id') as fa_id,
  actors.actor_of(:'x_id') as xa_id \gset

select is(
  array(select t.type || '=' || t.default_on from notifications.notification_types t order by 1),
  array['claim_decided=true', 'claim_submitted=true', 'content_hidden=true',
        'event_cancelled=true', 'event_changed=true', 'event_reminder=true', 'join_answer=true',
        'join_request=true', 'new_follower=true', 'new_message=true', 'reply=true', 'warning=true'],
  'twelve types exist now (claims K81, events K85, decisions 0103), all on by default');

-- New follower, repeats, the actor ------------------------------------------------------

select pg_temp.as_account(:'b_id', format('select api.follow(%L)::text', :'aa_id'));
select pg_temp.last('follow.created') as id \gset f1_
select is(pg_temp.deliver(:f1_id), '1', 'a new follower notifies the followee');
select is(pg_temp.row_of(:'a_id', 'new_follower'),
  row('new_follower', :'ba_id'::uuid, 'actor', :'aa_id'::uuid, '{}'::jsonb)::text,
  'as a type, the follower and the followee, with no text');
select is(pg_temp.deliver(:f1_id), '0', 'delivering the same event again creates nothing');
select pg_temp.as_account(:'b_id', format('select api.unfollow(%L)::text', :'aa_id'));
select pg_temp.as_account(:'b_id', format('select api.follow(%L)::text', :'aa_id'));
select pg_temp.last('follow.created') as id \gset f2_
select ok(:f2_id > :f1_id, 'following again emits a second event');
select is(pg_temp.deliver(:f2_id), '0',
  'the same recipient, type, subject and actor within the window is folded into the unseen row');
select is((select count(*)::integer from notifications.notifications
           where recipient_account_id = :'a_id'), 1, 'so the inbox keeps one row');

select kernel.emit('follow.created', jsonb_build_object(
  'follower_actor_id', :'aa_id'::uuid, 'followee_actor_id', :'aa_id'::uuid,
  'recipient_actor_ids', jsonb_build_array(:'aa_id'::uuid))) as id \gset self_
select is(pg_temp.deliver(:self_id), '0', 'the recipient who is the actor is dropped');
select is(pg_temp.deliver(-1), '0', 'an unknown event creates nothing');
select kernel.emit('post.edited', '{}') as id \gset other_
select is(pg_temp.deliver(:other_id), '0', 'an event with no notification type creates nothing');
select ok(not exists (select from notifications.delivered_events where event_id = :other_id),
  'and records nothing');

-- Folding ------------------------------------------------------------------------------

select is(pg_temp.deliver(pg_temp.follow(:'b_id', :'xa_id')), '1', 'a follow notifies x');
select created_at as x1_at from notifications.notifications where recipient_account_id = :'x_id' \gset
select is(pg_temp.deliver(pg_temp.follow(:'b_id', :'xa_id')), '0', 'a repeat folds into the unseen row');
select ok((select created_at from notifications.notifications where recipient_account_id = :'x_id')
          > :'x1_at'::timestamptz, 'which moves up to the newest event');
select pg_temp.as_account(:'x_id', format('select api.mark_seen(%L)::text',
  (select notification_id from notifications.notifications where recipient_account_id = :'x_id')));
select is(pg_temp.deliver(pg_temp.follow(:'b_id', :'xa_id')), '1',
  'once the row is seen, a new event within the window makes a new row');
select is(pg_temp.deliver(pg_temp.follow(:'c_id', :'xa_id')), '1', 'another actor is not folded');
update notifications.notifications set created_at = now() - interval '1 hour'
where recipient_account_id = :'x_id';
select is(pg_temp.deliver(pg_temp.follow(:'c_id', :'xa_id')), '1', 'a row outside the window is not folded');
insert into graph.mutes (muter_actor_id, muted_actor_id) values (:'xa_id', :'ea_id');
select is(pg_temp.deliver(pg_temp.follow(:'e_id', :'xa_id')), '0', 'a member who muted the actor is not told');

-- New message ----------------------------------------------------------------------------

select pg_temp.as_account(:'c_id', format('select api.open_direct(%L)::text', :'aa_id')) as id \gset conv_
select pg_temp.as_account(:'c_id', format('select api.send(%L, ''Hello there'')::text', :'conv_id'))
  as id \gset msg_
select is(pg_temp.deliver(pg_temp.last('message.sent')), '1', 'a message notifies the other participant');
select throws_ok(
  format('insert into notifications.notifications (recipient_account_id, type, params)
          values (%L, ''new_message'', ''{"text": "Hello there"}'')', :'a_id'),
  '23514', null, 'a parameter with spaces, such as message text, is refused by the table');
select is(pg_temp.row_of(:'a_id', 'new_message'),
  row('new_message', :'ca_id'::uuid, 'conversation', :'conv_id'::uuid,
      jsonb_build_object('conversation_id', :'conv_id'::uuid, 'message_id', :'msg_id'::uuid))::text,
  'with the conversation and message ids only, never the text');
select pg_temp.as_account(:'c_id', format('select api.send(%L, ''Again'')::text', :'conv_id'))
  as id \gset msg2_
select is(pg_temp.deliver(pg_temp.last('message.sent')), '0', 'a second message folds into the unseen row');
select is(pg_temp.row_of(:'a_id', 'new_message'),
  row('new_message', :'ca_id'::uuid, 'conversation', :'conv_id'::uuid,
      jsonb_build_object('conversation_id', :'conv_id'::uuid, 'message_id', :'msg2_id'::uuid))::text,
  'which now names the newest message');
select pg_temp.as_account(:'d_id', 'select api.set_preference(''new_message'', false)::text');
select pg_temp.as_account(:'b_id', format('select api.open_direct(%L)::text', :'da_id')) as id \gset bd_
select pg_temp.as_account(:'b_id', format('select api.send(%L, ''Hi'')::text', :'bd_id'));
select is(pg_temp.deliver(pg_temp.last('message.sent')), '0', 'messages switched off stop the inbox row');

-- Replies, a block, a type switched off ---------------------------------------------------

select pg_temp.post(:'a_id') as id \gset p1_
select pg_temp.comment(:'b_id', :'p1_id') as id \gset bc_
select is(pg_temp.deliver(pg_temp.last('comment.created')), '1', 'a comment notifies the post author');
select is(pg_temp.row_of(:'a_id', 'reply'),
  row('reply', :'ba_id'::uuid, 'post', :'p1_id'::uuid,
      jsonb_build_object('post_id', :'p1_id'::uuid, 'comment_id', :'bc_id'::uuid))::text,
  'as a reply on the post, with the post and comment ids');

select pg_temp.comment(:'d_id', :'p1_id');
select pg_temp.last('comment.created') as id \gset dc_
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'aa_id', :'da_id');
select is(pg_temp.deliver(:dc_id), '0', 'a comment by someone I blocked creates no notification');

select is(pg_temp.as_account(:'a_id', 'select api.set_preference(''reply'', false)::text'), '',
  'a member switches replies off');
select is(pg_temp.prefs(:'a_id'), 'claim_decided=true,claim_submitted=true,event_cancelled=true,event_changed=true,event_reminder=true,join_answer=true,join_request=true,new_follower=true,new_message=true,reply=false',
  'get_preferences lists every type that can be switched off, with the member''s choice');
select pg_temp.comment(:'e_id', :'p1_id');
select is(pg_temp.deliver(pg_temp.last('comment.created')), '0', 'a type switched off stops the inbox row');
select is(pg_temp.as_account(:'a_id', 'select api.set_preference(''reply'', true)::text'), '',
  'and switched back on');
select pg_temp.comment(:'e_id', :'p1_id');
select is(pg_temp.deliver(pg_temp.last('comment.created')), '1', 'the next reply arrives');
select actors.upsert_organization('test', 'k70', 'Fiddle Page') as id \gset page_
insert into actors.page_roles (page_actor_id, account_id) values (:'page_id', :'b_id');
select pg_temp.post(:'b_id') as id \gset bp_
select pg_temp.as_account(:'b_id', format(
  'select comment_id::text from api.add_comment(post => %L, text => ''Thanks'', acting_as => %L)',
  :'bp_id', :'page_id')) as id \gset pc_
-- add_comment names nobody when the commenter owns the post, so the rule is
-- tested with events that name a manager of the page, and a control.
select kernel.emit('comment.created', jsonb_build_object(
  'comment_id', :'pc_id'::uuid, 'post_id', :'bp_id'::uuid, 'author_actor_id', :'page_id'::uuid,
  'recipients', jsonb_build_array(jsonb_build_object('account', :'b_id'::uuid, 'role', 'post_author'))
)) as id \gset pm_
select is(pg_temp.deliver(:pm_id), '0',
  'a manager of the page the comment was written as is not told of it');
select kernel.emit('comment.created', jsonb_build_object(
  'comment_id', :'pc_id'::uuid, 'post_id', :'bp_id'::uuid, 'author_actor_id', :'page_id'::uuid,
  'recipients', jsonb_build_array(jsonb_build_object('account', :'a_id'::uuid, 'role', 'post_author'))
)) as id \gset pa_
select is(pg_temp.deliver(:pa_id), '1', 'while the same event naming someone else is delivered');
delete from notifications.notifications where params->>'comment_id' = :'pc_id';
select is(
  array[pg_temp.as_account(:'a_id', 'select api.set_preference(''sanction'', true)::text'),
        pg_temp.as_account(:'a_id', 'select api.set_preference(''reply'', null)::text')],
  array['kv:invalid', 'kv:invalid'], 'an unknown type or a missing choice is invalid');

-- Private group: members only -----------------------------------------------------------

insert into groups.groups (name, visibility, join_policy) values ('Circle', 'private', 'approval')
  returning group_id as id \gset grp_
insert into groups.memberships (group_id, actor_id, role)
  values (:'grp_id', :'ca_id', 'owner'), (:'grp_id', :'aa_id', 'member'), (:'grp_id', :'ea_id', 'member');
select pg_temp.post(:'a_id', :'grp_id') as id \gset gp1_
select pg_temp.post(:'c_id', :'grp_id') as id \gset gp2_
delete from groups.memberships where group_id = :'grp_id' and actor_id = :'aa_id';
select pg_temp.comment(:'e_id', :'gp1_id');
select pg_temp.last('comment.created') as id \gset gc1_
select ok((select payload->'recipients' from kernel.domain_events where id = :gc1_id)
          @> jsonb_build_array(jsonb_build_object('account', :'a_id'::uuid)),
  'the comment event still names the author who left the private group');
select is(pg_temp.deliver(:gc1_id), '0', 'but deliver drops them: they can no longer see the post');
select pg_temp.comment(:'e_id', :'gp2_id');
select is(pg_temp.deliver(pg_temp.last('comment.created')), '1', 'a member author is notified');

-- Join request to organizers --------------------------------------------------------------

insert into groups.groups (name, visibility, join_policy) values ('Fiddlers', 'public', 'approval')
  returning group_id as id \gset h_
insert into groups.memberships (group_id, actor_id, role) values (:'h_id', :'fa_id', 'owner');
select is(pg_temp.as_account(:'b_id', format('select api.join(%L)', :'h_id')), 'requested',
  'a member asks to join an approval group');
select is(pg_temp.deliver(pg_temp.last('group.join_requested')), '1', 'the organizer is notified');
select is(pg_temp.row_of(:'f_id', 'join_request'),
  row('join_request', :'ba_id'::uuid, 'group', :'h_id'::uuid, jsonb_build_object(
    'group_id', :'h_id'::uuid,
    'request_id', (select request_id from groups.join_requests where group_id = :'h_id')))::text,
  'with the group and request ids');
insert into groups.memberships (group_id, actor_id, role) values (:'h_id', :'da_id', 'organizer');
select pg_temp.as_account(:'c_id', format('select api.join(%L)', :'h_id'));
update groups.memberships set role = 'member' where group_id = :'h_id' and actor_id = :'da_id';
select is(pg_temp.deliver(pg_temp.last('group.join_requested')), '1',
  'a join request reaches the organizers who still organize');
select is(pg_temp.row_of(:'d_id', 'join_request'), null, 'not one who stepped down');

-- Own inbox and preferences only ---------------------------------------------------------

select is(pg_temp.inbox(:'a_id'), 'reply reply new_message new_follower',
  'a member lists their own notifications, newest first');
select is(pg_temp.inbox(:'b_id'), '', 'another member sees none of them');
select is(pg_temp.prefs(:'b_id'), 'claim_decided=true,claim_submitted=true,event_cancelled=true,event_changed=true,event_reminder=true,join_answer=true,join_request=true,new_follower=true,new_message=true,reply=true',
  'and keeps their own preferences');
select is(pg_temp.as_account(:'b_id', 'select count(*)::text from notifications.notifications'),
  'permission denied for schema notifications', 'members cannot read the tables directly');
select is(pg_temp.as_account(:'b_id', 'select api.deliver_notifications(1)::text'),
  'permission denied for function deliver_notifications', 'members cannot deliver');
create function pg_temp.no_account(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  execute 'set local role authenticated';
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;
select is(array[
    pg_temp.no_account('select count(*)::text from api.list_notifications()'),
    pg_temp.no_account('select api.mark_seen(gen_random_uuid())::text'),
    pg_temp.no_account('select count(*)::text from api.get_preferences()'),
    pg_temp.no_account('select api.set_preference(''reply'', true)::text'),
    pg_temp.no_account('select api.register_push_token(''t'', ''ios'')::text'),
    pg_temp.no_account('select api.remove_push_token(''t'')::text')],
  array_fill('kv:unauthenticated'::text, array[6]), 'every notifications RPC needs an account');
select is(array[
    pg_temp.as_account(:'z_id', 'select api.set_preference(''reply'', false)::text'),
    pg_temp.as_account(:'z_id', 'select api.mark_seen(gen_random_uuid())::text'),
    pg_temp.as_account(:'z_id', 'select api.register_push_token(''tok-z'', ''ios'')::text')],
  array_fill('kv:not_active'::text, array[3]), 'an account that may not take part cannot set, mark or register');
select is(
  array(select f.object from tests.own_functions() f join pg_proc p on p.oid = f.oid
        where f.schema not in ('notifications', 'api') and p.prosrc ~ 'notifications\.'),
  '{}'::text[], 'no function outside the module calls notifications');
select is(
  array(select f.name::text from tests.own_functions() f join pg_proc p on p.oid = f.oid
        where f.schema = 'api' and p.prosrc ~ 'notifications\.' order by 1),
  array['deliver_notifications', 'drop_push_tokens', 'get_preferences', 'list_notifications',
        'mark_seen', 'push_claim', 'push_done', 'push_receipts_due', 'record_receipts',
        'register_push_token', 'remove_push_token', 'set_preference'],
  'in api, only its own wrappers do');
select ok(not has_function_privilege('anon', 'api.list_notifications(timestamptz,uuid)', 'execute')
          and not has_function_privilege('anon', 'api.set_preference(text,boolean)', 'execute'),
  'visitors can neither list nor set');
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'aa_id', :'ca_id');
select is(pg_temp.inbox(:'a_id'), 'reply reply new_follower',
  'a notification from someone the member later blocks leaves the list');

-- Pages and mark_seen ---------------------------------------------------------------------

insert into notifications.notifications (recipient_account_id, type, created_at)
select :'g_id', 'new_follower', now() - make_interval(secs => i) from generate_series(1, 23) i;
select created_at as c1_at, notification_id as c1_id from notifications.notifications
where recipient_account_id = :'g_id' order by created_at desc, notification_id desc offset 19 limit 1 \gset
select is(pg_temp.as_account(:'g_id', 'select count(*)::text from api.list_notifications()'), '20',
  'a page holds 20');
select is(pg_temp.as_account(:'g_id', format(
  'select count(*)::text from api.list_notifications(%L, %L)', :'c1_at', :'c1_id')), '3',
  'the next page, from the last row''s time and id, holds the rest');
select is(pg_temp.as_account(:'g_id', format(
  'select count(*)::text from api.list_notifications(%L)', :'c1_at')), 'kv:invalid',
  'a cursor needs both parts');
select notification_id as up_id from notifications.notifications
where recipient_account_id = :'g_id' order by created_at desc offset 9 limit 1 \gset
select is(pg_temp.as_account(:'g_id', format('select api.mark_seen(%L)::text', :'up_id')), '',
  'a member marks notifications seen up to one');
select is(
  array[(select count(*)::integer from notifications.notifications
         where recipient_account_id = :'g_id' and seen_at is not null),
        (select count(*)::integer from notifications.notifications
         where recipient_account_id = :'g_id' and seen_at is null)],
  array[14, 9], 'that one and every older one are seen; newer ones are not');
select is(pg_temp.as_account(:'g_id', format('select api.mark_seen(%L)::text',
  (select notification_id from notifications.notifications where recipient_account_id = :'a_id' limit 1))),
  'kv:not_found', 'a member cannot mark another member''s notification');

-- Push tokens ----------------------------------------------------------------------------

select is(pg_temp.as_account(:'a_id',
  'select api.register_push_token(''ExponentPushToken[abc]'', ''ios'')::text'), '',
  'a member registers a device');
select pg_temp.as_account(:'b_id', 'select api.register_push_token(''ExponentPushToken[abc]'', ''android'')::text');
select is((select account_id::text || ':' || platform from notifications.push_tokens),
  :'b_id' || ':android', 'the same device signed in by another account moves to it');
select pg_temp.as_account(:'a_id', 'select api.remove_push_token(''ExponentPushToken[abc]'')::text');
select is((select count(*)::integer from notifications.push_tokens), 1,
  'another account cannot remove the token');
select pg_temp.as_account(:'b_id', 'select api.remove_push_token(''ExponentPushToken[abc]'')::text');
select is((select count(*)::integer from notifications.push_tokens), 0, 'its own account removes it');
select is(
  array[pg_temp.as_account(:'a_id', 'select api.register_push_token(''x'', ''web'')::text'),
        pg_temp.as_account(:'a_id', 'select api.register_push_token(''  '', ''ios'')::text')],
  array['kv:invalid', 'kv:invalid'], 'an unknown platform or a blank token is invalid');
insert into notifications.push_tokens (token, account_id, platform) values ('ExpoPushToken[z]', :'z_id', 'ios');
select pg_temp.as_account(:'z_id', 'select api.remove_push_token(''ExpoPushToken[z]'')::text');
select is((select count(*)::integer from notifications.push_tokens), 0,
  'an account that may not take part can still remove its own token');

select * from finish();
rollback;
