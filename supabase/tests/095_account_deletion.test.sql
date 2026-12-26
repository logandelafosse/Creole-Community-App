-- K96: account deletion request and cancel (US-61, tech spec 3.12). After a
-- request no read path returns the member's content to anyone else; a
-- cancel brings everything back; a group the member owns keeps running under
-- its co-organizers; every api view filters on actor status.
begin;
select plan(42);
-- The events here are years ahead.
update kernel.config set value = '36500' where key = 'events.max_days_ahead';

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

-- `expr` over the rows of `src` as `account` sees them: sorted and joined
-- with commas, or the error.
create function pg_temp.list(account uuid, expr text, src text) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(string_agg(%s, '','' order by %s), '''') from %s', expr, expr, src))
$$;

-- How many rows of `src` `account` sees, or the error.
create function pg_temp.n(account uuid, src text) returns text
language sql as $$ select pg_temp.as_account(account, 'select count(*) from ' || src) $$;

-- What `account` sees through each read path, one entry per path. Text
-- marks: the deleting member's name (Dee), post (dee-post), group post
-- (dee-group-post), comment (dee-comment), message (dee-message), group chat
-- message (dee-chat) and event (Dee night). A group chat row carries no
-- participant names, only its title and last message.
create function pg_temp.seen(account uuid, da uuid, va uuid, g uuid, dp uuid, vp uuid,
  conv uuid, ev uuid) returns text[]
language sql as $$
  select array[
    pg_temp.n(account, format('api.actor_view where actor_id = %L', da)),
    pg_temp.list(account, 'text', $q$api.get_timeline('everyone')$q$),
    pg_temp.list(account, 'text', $q$api.get_timeline('following')$q$),
    pg_temp.list(account, 'text', format($q$api.get_timeline('actor', %L)$q$, da)),
    pg_temp.list(account, 'text', format($q$api.get_timeline('group', %L)$q$, g)),
    pg_temp.list(account, $q$coalesce(text, '-') || '/' || coalesce(author_name, '-')$q$,
      format('api.get_post(%L)', dp)),
    pg_temp.list(account, 'text', format('api.list_comments(%L)', vp)),
    pg_temp.list(account, 'text', format('api.list_messages(%L)', conv)),
    pg_temp.list(account, $q$coalesce(other_name, '-') || '/' || coalesce(last_text, '-')$q$,
      $q$api.list_conversations() where kind = 'direct'$q$),
    pg_temp.list(account, $q$coalesce(title, '-') || '/' || coalesce(last_text, '-')$q$,
      $q$api.list_conversations() where kind = 'group_chat'$q$),
    pg_temp.list(account, $q$coalesce(name, '-') || '/' || role$q$,
      format('api.group_members(%L)', g)),
    pg_temp.list(account, 'member_count::text', format('api.get_group(%L)', g)),
    pg_temp.list(account, 'member_count::text', format('api.group_view(%L)', g)),
    pg_temp.list(account, 'name', format('api.actor_groups(%L)', da)),
    pg_temp.list(account, 'title', 'api.list_events()'),
    pg_temp.n(account, format('api.get_event(%L)', ev)),
    pg_temp.list(account, 'name', format('api.followers(%L)', va)),
    pg_temp.list(account, 'name', format('api.following(%L)', va)),
    pg_temp.list(account, $q$followers || '/' || following$q$, format('api.follow_counts(%L)', va)),
    pg_temp.n(account,
      format('api.list_notifications() where actor_id = %L', da))]
$$;

-- People: d deletes, v views, o co-organizes d's group, w is another member.
select tests.make_member() as id \gset d_
select tests.make_member() as id \gset v_
select tests.make_member() as id \gset o_
select tests.make_member() as id \gset w_
select actors.actor_of(:'d_id') as da, actors.actor_of(:'v_id') as va,
       actors.actor_of(:'o_id') as oa, actors.actor_of(:'w_id') as wa \gset
update actors.member_profiles set display_name = 'Dee' where actor_id = :'da';
update actors.member_profiles set display_name = 'Vic' where actor_id = :'va';
update actors.member_profiles set display_name = 'Oli' where actor_id = :'oa';
update actors.member_profiles set display_name = 'Wes' where actor_id = :'wa';

-- d owns a public group; o co-organizes it; v and w are members.
insert into groups.groups (name, visibility, join_policy)
values ('Bayou Readers', 'public', 'open') returning group_id as g \gset
insert into groups.memberships (group_id, actor_id, role) values
  (:'g', :'da', 'owner'), (:'g', :'oa', 'organizer'), (:'g', :'va', 'member'),
  (:'g', :'wa', 'member');
insert into graph.follows (follower_actor_id, followee_actor_id) values
  (:'va', :'da'), (:'da', :'va');

-- d's content: a post, a group post, a comment on v's post, a direct
-- message, an event. v has a post and a message of their own.
insert into content.posts (author_actor_id, account_id, text, content_language, screening_state)
values (:'da', :'d_id', 'dee-post', 'en', 'passed') returning post_id as dp \gset
insert into content.posts (author_actor_id, account_id, text, content_language, screening_state,
                           group_id)
values (:'da', :'d_id', 'dee-group-post', 'en', 'passed', :'g');
insert into content.posts (author_actor_id, account_id, text, content_language, screening_state)
values (:'va', :'v_id', 'vic-post', 'en', 'passed') returning post_id as vp \gset
insert into content.comments (post_id, author_actor_id, account_id, text)
values (:'vp', :'da', :'d_id', 'dee-comment'), (:'vp', :'va', :'v_id', 'vic-comment');
insert into messaging.conversations (kind, direct_pair)
values ('direct', array[least(:'da'::uuid, :'va'::uuid), greatest(:'da'::uuid, :'va'::uuid)])
returning conversation_id as conv \gset
insert into messaging.participants (conversation_id, actor_id) values (:'conv', :'da'), (:'conv', :'va');
insert into messaging.messages (conversation_id, sender_actor_id, text)
values (:'conv', :'va', 'vic-message');
insert into messaging.messages (conversation_id, sender_actor_id, text, created_at)
values (:'conv', :'da', 'dee-message', clock_timestamp() + interval '1 second');
insert into messaging.conversations (kind, title) values ('group_chat', 'Porch talk')
returning conversation_id as gc \gset
insert into messaging.participants (conversation_id, actor_id)
values (:'gc', :'da'), (:'gc', :'va'), (:'gc', :'oa');
insert into messaging.messages (conversation_id, sender_actor_id, text)
values (:'gc', :'va', 'vic-chat');
insert into messaging.messages (conversation_id, sender_actor_id, text, created_at)
values (:'gc', :'da', 'dee-chat', clock_timestamp() + interval '1 second');
select pg_temp.as_account(:'d_id', format('select event_id from api.create_event(%L)',
  jsonb_build_object('title', 'Dee night', 'starts_at', '2030-01-10T18:00:00-06:00',
    'time_zone', 'America/Chicago', 'mode', 'online', 'online_url', 'https://example.com/m',
    'content_language', 'en'))) as ev \gset

-- d's own choices, which a cancel must keep.
select pg_temp.as_account(:'d_id', $$select api.set_message_policy('nobody')$$);
select pg_temp.as_account(:'d_id', $$select api.set_preference('new_follower', false)$$);

select set_config('t.d', :'d_id', true) as t_d, set_config('t.v', :'v_id', true) as t_v \gset

-- Sessions: Supabase Auth's tables, stood in where the database has none.
-- The CI image has auth.refresh_tokens but no auth.sessions, and may not
-- create it, so the sessions part runs only where that table exists.
do $$
begin
  begin
    if to_regclass('auth.sessions') is null then
      create table auth.sessions (id uuid primary key, user_id uuid not null);
    end if;
  exception when others then null;
  end;
  if to_regclass('auth.refresh_tokens') is null then
    create table auth.refresh_tokens (id bigserial primary key, token text, user_id text);
  end if;
exception when insufficient_privilege then null;
end $$;
-- How many sessions `a` and `b` have, as an array (dynamic: the table may be missing).
create function pg_temp.sessions(a uuid, b uuid) returns bigint[] language plpgsql as $$
declare
  result bigint[];
begin
  execute 'select array[(select count(*) from auth.sessions where user_id = $1),
                        (select count(*) from auth.sessions where user_id = $2)]'
    into result using a, b;
  return result;
end $$;
do $$
begin
  if to_regclass('auth.sessions') is not null then
    execute 'insert into auth.sessions (id, user_id) values (gen_random_uuid(), $1),
             (gen_random_uuid(), $1), (gen_random_uuid(), $2)'
      using current_setting('t.d')::uuid, current_setting('t.v')::uuid;
  end if;
end $$;
insert into auth.refresh_tokens (token, user_id) values ('t-d', :'d_id'), ('t-v', :'v_id');
insert into notifications.push_tokens (token, account_id, platform)
values ('ExponentPushToken[dee]', :'d_id', 'ios');
insert into notifications.notifications (recipient_account_id, type, actor_id, subject_type,
                                         subject_id)
values (:'v_id', 'new_follower', :'da', 'actor', :'va');

select is(pg_temp.seen(:'v_id', :'da', :'va', :'g', :'dp', :'vp', :'conv', :'ev'), array[
  '1', 'dee-group-post,dee-post,vic-post', 'dee-group-post,dee-post,vic-post',
  'dee-group-post,dee-post', 'dee-group-post', 'dee-post/Dee', 'dee-comment,vic-comment',
  'dee-message,vic-message', 'Dee/dee-message', 'Porch talk/dee-chat',
  'Dee/owner,Oli/organizer,Vic/member,Wes/member', '4', '4', 'Bayou Readers', 'Dee night', '1',
  'Dee', 'Dee', '1/1', '1'],
  'before the request, another member sees the profile, posts, comments, messages, events, '
  'follows and notices');

-- The request ---------------------------------------------------------------------------

select pg_temp.as_account(:'d_id', 'select api.request_deletion()') as purge \gset
select ok(:'purge'::timestamptz between now() + interval '14 days' - interval '1 minute'
                                     and now() + interval '14 days' + interval '1 minute',
  'the request returns a purge time 14 days out (identity.deletion_grace_days)');
select is(
  (select row(access_state, resume_state, purge_at = :'purge'::timestamptz)::text
   from identity.accounts where account_id = :'d_id'),
  '(deletion_pending,active,t)', 'the account is deletion_pending and remembers it was active');
select is(
  pg_temp.as_account(:'d_id', 'select row(state, purge_at = ' || quote_literal(:'purge')
                               || '::timestamptz)::text from api.get_gate()'),
  '(deletion_pending,t)', 'the gate reports the pending deletion and the purge time');
select is(
  (select array_agg(payload::text) from kernel.domain_events
   where event_type = 'account.deletion_requested'),
  array[jsonb_build_object('account_id', :'d_id'::uuid)::text],
  'the request emits account.deletion_requested with the account id only');
select is(
  array[(select count(*) from auth.refresh_tokens where user_id = :'d_id'),
        (select count(*) from auth.refresh_tokens where user_id = :'v_id')],
  array[0, 1]::bigint[], 'every refresh token of the account goes, and only its own');
select case when to_regclass('auth.sessions') is null
  then skip('this database has no auth.sessions table', 1)
  else is(pg_temp.sessions(:'d_id', :'v_id'), array[0, 1]::bigint[],
          'every session of the account ends, and only its own') end;
select tests.set_service();
select is(
  api.drop_push_tokens((select max(id) from kernel.domain_events
                        where event_type = 'account.deletion_requested')),
  1, 'the push module forgets the account''s devices when the event is dispatched');
select tests.reset_role();
select is(pg_temp.seen(:'v_id', :'da', :'va', :'g', :'dp', :'vp', :'conv', :'ev'), array[
  '0', 'vic-post', 'vic-post', 'kv:not_found', '', '-/-', 'vic-comment', 'vic-message', '',
  'Porch talk/vic-chat', 'Oli/organizer,Vic/member,Wes/member', '3', '3', '', '', '0', '', '',
  '0/0', '0'],
  'after the request no read path returns the member''s profile, posts, comments, messages, '
  'events, follows or notices');
select is(pg_temp.seen(:'o_id', :'da', :'va', :'g', :'dp', :'vp', :'conv', :'ev'),
  array['0', 'vic-post', '', 'kv:not_found', '', '-/-', 'vic-comment', 'kv:not_found', '',
        'Porch talk/vic-chat', 'Oli/organizer,Vic/member,Wes/member', '3', '3', '', '', '0', '',
        '', '0/0', '0'],
  'nor to a co-organizer of the member''s group');
select is(
  pg_temp.as_account(:'v_id', format(
    'select count(*) from api.search_groups(''Bayou'') where group_id = %L', :'g')),
  '1', 'the group the member owns is still found');

-- The group keeps running under its co-organizers ------------------------------------

select is(
  pg_temp.as_account(:'o_id', format(
    $$select state from api.create_post(%L, 'en', 'oli-group-post', null, null, %L)$$,
    :'oa', :'g')),
  'published', 'a co-organizer still posts in the group');
select is(
  pg_temp.as_account(:'o_id', format('select api.remove_member(%L, %L)', :'g', :'wa')),
  '', 'a co-organizer still removes a member');
select is(
  (select role from groups.memberships where group_id = :'g' and actor_id = :'da'),
  'owner', 'the member keeps the ownership (handed over only at the purge)');

-- What the member may still do ------------------------------------------------------------

select is(pg_temp.as_account(:'d_id', 'select api.request_deletion()'),
  'kv:invalid_transition', 'a second request is refused');
select is(
  pg_temp.as_account(:'d_id', $$select api.create_post(actors.actor_of(auth.uid()), 'en', 'x')$$),
  'kv:not_active', 'a deletion_pending member cannot post');
select is(pg_temp.as_account(:'v_id', 'select api.cancel_deletion()'),
  'kv:invalid_transition', 'an account with no pending deletion cannot cancel');
select is(pg_temp.as_account(null, 'select api.request_deletion()'), 'kv:unauthenticated',
  'a request needs a signed-in account');

-- The cancel -----------------------------------------------------------------------------

select is(pg_temp.as_account(:'d_id', 'select api.cancel_deletion()'), 'active',
  'the cancel returns the account to the state it came from');
select is(
  (select row(access_state, resume_state, purge_at, resume_changed_at)::text
   from identity.accounts where account_id = :'d_id'),
  '(active,,,)', 'the cancel clears the purge time');
select is(
  pg_temp.as_account(:'d_id', 'select row(state, purge_at)::text from api.get_gate()'),
  '(active,)', 'the gate no longer reports a deletion');
select is(
  (select array_agg(payload::text) from kernel.domain_events
   where event_type = 'account.deletion_cancelled'),
  array[jsonb_build_object('account_id', :'d_id'::uuid)::text],
  'the cancel emits account.deletion_cancelled with the account id only');
select is(pg_temp.seen(:'v_id', :'da', :'va', :'g', :'dp', :'vp', :'conv', :'ev'), array[
  '1', 'dee-group-post,dee-post,oli-group-post,vic-post',
  'dee-group-post,dee-post,oli-group-post,vic-post',
  'dee-group-post,dee-post', 'dee-group-post,oli-group-post', 'dee-post/Dee',
  'dee-comment,vic-comment', 'dee-message,vic-message', 'Dee/dee-message',
  'Porch talk/dee-chat', 'Dee/owner,Oli/organizer,Vic/member', '3', '3', 'Bayou Readers',
  'Dee night', '1', 'Dee', 'Dee', '1/1', '1'],
  'the cancel restores the profile, posts, comments, messages, events, follows and memberships');
select is(
  array[pg_temp.as_account(:'d_id', 'select api.get_message_policy()'),
        pg_temp.as_account(:'d_id',
          $$select "on"::text from api.get_preferences() where type = 'new_follower'$$)],
  array['nobody', 'false'], 'the cancel keeps the member''s preferences');
select is(
  pg_temp.as_account(:'d_id', 'select count(*) from api.my_actors'), '1',
  'the member acts as themself again');

-- From and back to other states ------------------------------------------------------------

-- A suspended member may ask (admit would refuse them); a suspension that
-- ends during the grace period still ends after a cancel.
select tests.make_member() as id \gset s_
insert into moderation.sanctions (account_id, kind, starts_at, until)
values (:'s_id', 'suspension', now() - interval '1 day', now() + interval '1 day');
select identity.advance(:'s_id', 'suspend') as done \gset
update identity.accounts set state_changed_at = now() - interval '1 day' where account_id = :'s_id';
select is(pg_temp.as_account(:'s_id', 'select api.request_deletion() is not null'), 'true',
  'a suspended member can request deletion');
update moderation.sanctions set until = now() - interval '1 hour' where account_id = :'s_id';
select is(pg_temp.as_account(:'s_id', 'select api.cancel_deletion()'), 'suspended',
  'a cancel returns a suspended member to suspended');
select is(moderation.end_suspensions(), 1, 'the sweep picks up the suspension that ended meanwhile');
select is((select access_state from identity.accounts where account_id = :'s_id'), 'active',
  'and reinstates the member');

-- A suspension given while the deletion is pending is kept: the cancel
-- returns the member to suspended, and the sweep reinstates them when it ends.
select tests.make_member() as id \gset q_
select tests.make_member() as id \gset m_
insert into identity.roles (account_id, role) values (:'m_id', 'moderator');
insert into content.posts (author_actor_id, account_id, text, content_language, screening_state)
values (actors.actor_of(:'q_id'), :'q_id', 'q-post', 'en', 'passed') returning post_id as qp \gset
select pg_temp.as_account(:'q_id', 'select api.request_deletion()') as q_purge \gset
select pg_temp.as_account(:'m_id', format('select api.act(%L, %L, %L, %L)::text',
  jsonb_build_object('subject_type', 'post', 'subject_id', :'qp'), 'suspend', 'spam',
  now() + interval '1 day')) as q_act \gset
select is(
  (select row(access_state, resume_state, resume_changed_at = now())::text
   from identity.accounts where account_id = :'q_id'),
  '(deletion_pending,suspended,t)',
  'a suspension during a pending deletion stays deletion_pending and is kept for a cancel');
select is(pg_temp.as_account(:'q_id', 'select api.cancel_deletion()'), 'suspended',
  'the cancel returns the member to suspended, not active');
update moderation.sanctions set starts_at = now() - interval '1 hour', until = now()
where account_id = :'q_id';
select moderation.end_suspensions() as q_swept \gset
select is((select access_state from identity.accounts where account_id = :'q_id'), 'active',
  'the sweep reinstates the member when the suspension ends');

-- An account still at the gate may ask too, and goes back to its step.
select tests.make_account() as id \gset p_
select pg_temp.as_account(:'p_id', 'select api.request_deletion()') as p_purge \gset
select is(pg_temp.as_account(:'p_id', 'select api.cancel_deletion()'), 'pending_age',
  'an account at the gate can request and cancel, and returns to its step');

-- Back at the invite step, the clock starts again from the cancel, so the
-- daily cleanup does not count the grace period against it.
select tests.make_account() as id \gset i_
select identity.advance(:'i_id', 'age_adult') as i_state \gset
update identity.accounts set state_changed_at = now() - interval '8 days'
where account_id = :'i_id';
select pg_temp.as_account(:'i_id', 'select api.request_deletion()') as i_purge \gset
select is(pg_temp.as_account(:'i_id', 'select api.cancel_deletion()'), :'i_state',
  'an account at the invite step returns to it');
select identity.cleanup_pending() as cleaned \gset
select is(
  (select row(access_state, state_changed_at = now())::text
   from identity.accounts where account_id = :'i_id'),
  '(pending_invite,t)', 'its clock restarts at the cancel, so the cleanup keeps it');

-- An applicant already turned down cannot clear their purge with a request
-- and a cancel.
insert into kernel.config (key, value) values ('identity.signup_mode', '"approval"')
on conflict (key) do update set value = excluded.value;
select tests.make_account() as id \gset r_
select identity.advance(:'r_id', 'age_adult') as r_state \gset
update identity.accounts set purge_at = now() where account_id = :'r_id';
select is(
  array[pg_temp.as_account(:'r_id', 'select api.request_deletion()'),
        (select row(access_state, purge_at = now())::text
         from identity.accounts where account_id = :'r_id')],
  array['kv:invalid_transition', '(pending_approval,t)'],
  'a turned-down applicant cannot request deletion, and their purge stays due');

-- Privileges and invariants ------------------------------------------------------------------

select ok(
  not has_function_privilege('anon', 'api.request_deletion()', 'execute')
  and not has_function_privilege('anon', 'api.cancel_deletion()', 'execute')
  and not has_function_privilege('authenticated', 'identity.request_deletion(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'identity.end_sessions(uuid)', 'execute'),
  'visitors cannot call the RPCs, and members cannot call the module functions directly');
select is(
  array(select rule || ':' || object from tests.invariant_violations()
        where object in ('api.request_deletion()', 'api.cancel_deletion()') order by 1),
  '{}'::text[], 'both RPCs are write RPCs with reviewed admit and emit exemptions');
select is(
  array(select e.rule from kernel.invariant_exemptions e
        where e.object in ('api.request_deletion()', 'api.cancel_deletion()') order by 1),
  array['admit', 'admit', 'emit', 'emit'], 'the exemptions are exactly admit and emit');

-- Every api view that returns actor content filters on actor status: it
-- reads actors.actors.status and compares it with 'active', or reads posts
-- through content.posts_visible. Views listed here return none: the
-- caller's own rows, a code list, or media metadata reached only by an id
-- from content that is itself filtered. The read RPCs are covered by the
-- matrix (pg_temp.seen) above.
create function pg_temp.filters(v oid) returns boolean language sql as $$
  select (exists (select from pg_rewrite r join pg_depend d
                  on d.classid = 'pg_rewrite'::regclass and d.objid = r.oid
                  where r.ev_class = v and d.refobjid = 'actors.actors'::regclass
                    and d.refobjsubid = (select attnum from pg_attribute
                                         where attrelid = 'actors.actors'::regclass
                                           and attname = 'status'))
          and pg_get_viewdef(v) ~ 'status = ''active''::text')
      or exists (select from pg_rewrite r join pg_depend d
                 on d.classid = 'pg_rewrite'::regclass and d.objid = r.oid
                 where r.ev_class = v and d.refobjid = 'content.posts_visible'::regclass)
$$;
select is(
  array(
    select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'api' and c.relkind = 'v' and not pg_temp.filters(c.oid)
      and c.relname not in ('my_claims', 'my_profile', 'organization_types', 'media_view')
    order by 1),
  '{}'::text[], 'every api view over actor content filters on actor status');
select is(
  array(select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'api' and c.relkind = 'v'
          and c.relname in ('my_claims', 'my_profile', 'organization_types', 'media_view')
        order by 1),
  array['media_view', 'my_claims', 'my_profile', 'organization_types'],
  'the views exempt from the status check all still exist');
select is(
  array(select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'api' and c.relkind = 'v' and pg_temp.filters(c.oid) order by 1),
  array['actor_view', 'my_actors'], 'the check sees the views that filter');

select * from finish();
rollback;
