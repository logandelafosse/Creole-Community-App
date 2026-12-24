-- K97: purge_account in every module (US-61, architecture 3.7). A member with
-- data in every module is purged; afterwards their account ID is found in no
-- column of any module table or of auth, and their member actor ID only in the kept
-- (tombstoned) moderation rows. Ownership moves or the group is archived, a
-- page left with no manager is unclaimed, a second purge changes nothing,
-- and only service_role can run it.
begin;
select plan(41);

-- Every `schema.table.column` of a module or auth table whose value holds `id`
-- (uuid, uuid[], text, text[], jsonb and json columns).
create function pg_temp.hits(id uuid) returns text[]
language plpgsql as $$
declare
  c record;
  n bigint;
  found text[] := '{}';
begin
  for c in
    select x.table_schema, x.table_name, x.column_name
    from information_schema.columns x
    join information_schema.tables t
      on t.table_schema = x.table_schema and t.table_name = x.table_name
    where t.table_type = 'BASE TABLE'
      and (x.table_schema in (select tests.module_schemas()) or x.table_schema = 'auth')
      and (x.data_type in ('uuid', 'text', 'character varying', 'jsonb', 'json')
           or x.udt_name in ('_uuid', '_text'))
    order by 1, 2, 3
  loop
    execute format('select count(*) from %I.%I where %I::text like $1',
                   c.table_schema, c.table_name, c.column_name)
      into n using '%' || id::text || '%';
    if n > 0 then
      found := found || format('%s.%s.%s', c.table_schema, c.table_name, c.column_name);
    end if;
  end loop;
  return found;
end $$;

-- Every row of every module table, as one hash.
create function pg_temp.fingerprint() returns text
language plpgsql as $$
declare
  t record;
  h text;
  acc text := '';
begin
  for t in
    select table_schema, table_name from information_schema.tables
    where table_type = 'BASE TABLE' and table_schema in (select tests.module_schemas())
    order by 1, 2
  loop
    execute format('select md5(coalesce(string_agg(x::text, ''|'' order by x::text), ''''))
                    from %I.%I x', t.table_schema, t.table_name) into h;
    acc := acc || t.table_schema || '.' || t.table_name || '=' || h || ';';
  end loop;
  return md5(acc);
end $$;

-- People: d is purged; v, o, w stay. o and w co-organize d's group (o longer).
select tests.make_member() as id \gset d_
select tests.make_member() as id \gset v_
select tests.make_member() as id \gset o_
select tests.make_member() as id \gset w_
select actors.actor_of(:'d_id') as da, actors.actor_of(:'v_id') as va,
       actors.actor_of(:'o_id') as oa, actors.actor_of(:'w_id') as wa \gset

-- identity and kernel
insert into identity.roles (account_id, role, granted_by) values (:'d_id', 'moderator', :'v_id');
insert into identity.active_days (account_id, day) values (:'d_id', current_date);
insert into identity.invite_attempts (account_id) values (:'d_id');
insert into identity.invite_codes (code_hash, max_uses, created_by) values ('h-d', 1, :'d_id');
-- d's stored Sign in with Apple token (a Vault secret where Vault exists).
select identity.store_apple_token(:'d_id', 'rt-dee');
update kernel.config set updated_by = :'d_id' where key = 'events.reminder_lead_minutes';

-- media: d's avatar, group photo and page-post photo; one of v's.
select gen_random_uuid() as m1, gen_random_uuid() as m2, gen_random_uuid() as m3,
       gen_random_uuid() as mv \gset
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
values (:'m1', :'d_id', 'avatar', 'media', :'d_id' || '/' || :'m1', 1, 1, 1),
       (:'m2', :'d_id', 'group', 'media', :'d_id' || '/' || :'m2', 1, 1, 1),
       (:'m3', :'d_id', 'post', 'posts', :'d_id' || '/' || :'m3', 1, 1, 1),
       (:'mv', :'v_id', 'post', 'posts', :'v_id' || '/' || :'mv', 1, 1, 1);
update actors.member_profiles set display_name = 'Dee', avatar_media_id = :'m1'
where actor_id = :'da';

-- actors: page p managed by d alone, page q by d and v, page r unclaimed
-- with d's pending claim; d decided v's claim on q.
insert into actors.actors (kind) values ('page') returning actor_id as p \gset
insert into actors.actors (kind) values ('page') returning actor_id as q \gset
insert into actors.actors (kind) values ('page') returning actor_id as r \gset
insert into actors.pages (actor_id, name, claimed) values
  (:'p', 'Bayou Press', true), (:'q', 'Porch Radio', true), (:'r', 'Levee Club', false);
insert into actors.page_roles (page_actor_id, account_id) values
  (:'p', :'d_id'), (:'q', :'d_id'), (:'q', :'v_id');
insert into actors.claims (page_actor_id, account_id, proof_text) values (:'r', :'d_id', 'proof');
insert into actors.claims (page_actor_id, account_id, proof_text, state, decided_by, decided_at)
values (:'q', :'v_id', 'proof', 'approved', :'d_id', now());

-- groups: g owned by d (o organizer since 10 days, w since 1 day, v member);
-- h owned by d with no co-organizer; k is v's, with d's pending request.
insert into groups.groups (name, visibility, join_policy, photo_media_id)
values ('Bayou Readers', 'public', 'open', :'m2') returning group_id as g \gset
insert into groups.groups (name, visibility, join_policy)
values ('Quiet Corner', 'public', 'open') returning group_id as h \gset
insert into groups.groups (name, visibility, join_policy)
values ('Fiddlers', 'private', 'approval') returning group_id as k \gset
insert into groups.memberships (group_id, actor_id, role, joined_at) values
  (:'g', :'da', 'owner', now() - interval '20 days'),
  (:'g', :'oa', 'organizer', now() - interval '10 days'),
  (:'g', :'wa', 'organizer', now() - interval '1 day'),
  (:'g', :'va', 'member', now() - interval '15 days'),
  (:'h', :'da', 'owner', now()), (:'h', :'va', 'member', now()),
  (:'k', :'va', 'owner', now());
insert into groups.join_requests (group_id, actor_id) values (:'k', :'da');

-- graph
insert into graph.follows (follower_actor_id, followee_actor_id) values
  (:'da', :'va'), (:'va', :'da');
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'da', :'wa');
insert into graph.mutes (muter_actor_id, muted_actor_id) values (:'wa', :'da');

-- content: d's post (with a revision, v's comment and reactions on both),
-- d's group post, v's post with d's comment, d's comment as page p, d's
-- reaction, and a post d wrote as page p.
insert into content.posts (author_actor_id, account_id, text, content_language)
values (:'da', :'d_id', 'dee-post', 'en') returning post_id as dp \gset
insert into content.post_revisions (post_id, revision, text, content_language)
values (:'dp', 1, 'dee-first', 'en');
insert into content.posts (author_actor_id, account_id, text, content_language, group_id)
values (:'da', :'d_id', 'dee-group-post', 'en', :'g');
insert into content.posts (author_actor_id, account_id, text, content_language)
values (:'va', :'v_id', 'vic-post', 'en') returning post_id as vp \gset
insert into content.posts (author_actor_id, account_id, text, content_language, photo_media_ids)
values (:'p', :'d_id', 'press-post', 'en', array[:'m3']::uuid[]) returning post_id as pp \gset
insert into content.comments (post_id, author_actor_id, account_id, text)
values (:'dp', :'va', :'v_id', 'vic-on-dee') returning comment_id as vc \gset
insert into content.comments (post_id, author_actor_id, account_id, text) values
  (:'vp', :'da', :'d_id', 'dee-on-vic'), (:'vp', :'p', :'d_id', 'press-on-vic'),
  (:'vp', :'wa', :'w_id', 'wes-on-vic');
insert into content.reactions (target_type, target_id, actor_id, kind)
select 'post', :'vp'::uuid, :'da'::uuid, min(kind) from content.reaction_kinds
union all select 'post', :'dp', :'va', min(kind) from content.reaction_kinds
union all select 'comment', :'vc', :'wa', min(kind) from content.reaction_kinds;

-- messaging: a direct conversation d-v; a group chat d, v, o where v has
-- read up to d's message (and wrote after it); a group chat of d and o only.
insert into messaging.conversations (kind, direct_pair)
values ('direct', array[least(:'da'::uuid, :'va'::uuid), greatest(:'da'::uuid, :'va'::uuid)])
returning conversation_id as dm \gset
insert into messaging.participants (conversation_id, actor_id) values (:'dm', :'da'), (:'dm', :'va');
insert into messaging.messages (conversation_id, sender_actor_id, text)
values (:'dm', :'da', 'dee-message');
insert into messaging.conversations (kind, title) values ('group_chat', 'Porch talk')
returning conversation_id as gc \gset
insert into messaging.participants (conversation_id, actor_id)
values (:'gc', :'da'), (:'gc', :'va'), (:'gc', :'oa');
insert into messaging.messages (conversation_id, sender_actor_id, text, created_at)
values (:'gc', :'va', 'vic-chat', clock_timestamp() - interval '1 minute')
returning message_id as vm \gset
insert into messaging.messages (conversation_id, sender_actor_id, text)
values (:'gc', :'da', 'dee-chat') returning message_id as dmsg \gset
insert into messaging.read_cursors (conversation_id, actor_id, last_read_message_id)
values (:'gc', :'va', :'dmsg');
insert into messaging.message_policies (actor_id, policy) values (:'da', 'nobody');
insert into messaging.messages (conversation_id, sender_actor_id, text, created_at)
values (:'gc', :'va', 'vic-after', now() + interval '1 second') returning message_id as vm2 \gset
insert into messaging.conversations (kind, title) values ('group_chat', 'Two')
returning conversation_id as gc2 \gset
insert into messaging.participants (conversation_id, actor_id) values (:'gc2', :'da'), (:'gc2', :'oa');
insert into messaging.messages (conversation_id, sender_actor_id, text) values (:'gc2', :'oa', 'oli-alone');

-- events: d's future and past events, v's event with d going, and an event
-- d made for page p.
insert into events.events (organizer_actor_id, account_id, title, starts_at, time_zone, mode,
                           online_url) values
  (:'da', :'d_id', 'Dee night', now() + interval '30 days', 'America/Chicago', 'online',
   'https://example.com/a'),
  (:'da', :'d_id', 'Dee past', now() - interval '30 days', 'America/Chicago', 'online',
   'https://example.com/b');
insert into events.events (organizer_actor_id, account_id, title, starts_at, time_zone, mode,
                           online_url)
values (:'va', :'v_id', 'Vic night', now() + interval '5 days', 'America/Chicago', 'online',
        'https://example.com/c') returning event_id as ve \gset
insert into events.events (organizer_actor_id, account_id, title, starts_at, time_zone, mode,
                           online_url)
values (:'p', :'d_id', 'Press night', now() + interval '9 days', 'America/Chicago', 'online',
        'https://example.com/d') returning event_id as pe \gset
insert into events.rsvps (event_id, actor_id)
select e.event_id, :'va'::uuid from events.events e where e.title = 'Dee night'
union all select :'ve', :'da';

-- feed and notifications
insert into feed.suggestions_done (account_id) values (:'d_id');
insert into notifications.preferences (account_id, type, "on") values (:'d_id', 'new_follower', false);
insert into notifications.push_tokens (token, account_id, platform)
values ('ExponentPushToken[dee]', :'d_id', 'ios');
insert into notifications.push_tickets (ticket_id, token) values ('tk-dee', 'ExponentPushToken[dee]');
insert into notifications.notifications (recipient_account_id, type, actor_id, subject_type, subject_id)
values (:'d_id', 'new_follower', :'va', 'actor', :'da'),
       (:'v_id', 'new_follower', :'da', 'actor', :'va');

-- moderation: d reported v's post (c1); v reported d's post (c2) and d's
-- profile (c3); v reported the post d wrote as page p (c5); v warned d and d hid v's post (the log); d's sanction,
-- rate counter and hidden profile.
insert into moderation.cases (subject_type, subject_id, scope_kind) values
  ('post', :'vp', 'global') returning case_id as c1 \gset
insert into moderation.cases (subject_type, subject_id, scope_kind) values
  ('post', :'dp', 'global') returning case_id as c2 \gset
insert into moderation.cases (subject_type, subject_id, scope_kind) values
  ('profile', :'da', 'global') returning case_id as c3 \gset
insert into moderation.cases (subject_type, subject_id, scope_kind) values
  ('post', :'pp', 'global') returning case_id as c5 \gset
insert into moderation.evidence (case_id, snapshot) values
  (:'c5', content.post_snapshot(:'pp')), (:'c1', content.post_snapshot(:'vp')), (:'c2', content.post_snapshot(:'dp')),
  (:'c3', actors.profile_snapshot(:'da'));
insert into moderation.reports (case_id, reporter_account_id, reason) values
  (:'c1', :'d_id', 'spam'), (:'c2', :'v_id', 'spam'), (:'c3', :'v_id', 'other');
insert into moderation.actions (actor_account_id, scope_kind, action, subject_type, subject_id,
                                note, case_id) values
  (:'v_id', 'global', 'warn', 'profile', :'da', 'warned', :'c3'),
  (:'d_id', 'global', 'hide', 'post', :'vp', 'hid', :'c1');
insert into moderation.sanctions (account_id, kind) values (:'d_id', 'warning');
insert into moderation.rate_counters (account_id, action_kind, window_start, period_seconds, count)
values (:'d_id', 'post', now(), 3600, 1);
insert into moderation.hidden_subjects (subject_type, subject_id)
values ('profile', :'da'), ('post', :'dp'), ('message', :'dmsg');
insert into moderation.screenings (subject_type, subject_id, state, text_hash)
values ('post', :'dp', 'passed', repeat('0', 64));
-- c4: v's later group-chat message, with d's message in its context.
insert into moderation.cases (subject_type, subject_id, scope_kind) values
  ('message', :'vm2', 'global') returning case_id as c4 \gset
insert into moderation.evidence (case_id, snapshot) values (:'c4', messaging.message_snapshot(:'vm2'));

-- Supabase Auth's audit log (stood in where the database has none).
do $$ begin if to_regclass('auth.audit_log_entries') is null then
  create table auth.audit_log_entries (id uuid primary key, payload json); end if; end $$;
insert into auth.audit_log_entries (id, payload) values
  (gen_random_uuid(), json_build_object('actor_id', :'d_id', 'action', 'login')),
  (gen_random_uuid(), json_build_object('actor_id', :'v_id', 'traits', json_build_object('user_id', :'d_id'))),
  (gen_random_uuid(), json_build_object('actor_id', :'v_id', 'action', 'login'));

select is(
  (select array_agg(e.case_id::text order by e.case_id) from moderation.evidence e
   where e.subject_account_id = :'d_id'),
  (select array_agg(x order by x) from unnest(array[:'c2', :'c3', :'c5']) x),
  'evidence names the account behind its subject, also behind a page');
select is(position(:'d_id' in (select string_agg(e.snapshot::text, '') from moderation.evidence e)), 0,
  'and no snapshot, which is what moderators read, names it');

select ok(array_length(pg_temp.hits(:'d_id'), 1) > 15,
  'before the purge, the account id is in many module tables');

-- Who may run it ---------------------------------------------------------------------------

select tests.set_member(:'d_id');
select throws_ok(format('select api.purge_account(%L)', :'d_id'), '42501', null,
  'a member cannot run api.purge_account');
select throws_ok(format('select kernel.purge_account(%L)', :'d_id'), '42501', null,
  'a member cannot run kernel.purge_account');
select tests.reset_role();
select tests.set_anon();
select throws_ok(format('select api.purge_account(%L)', :'d_id'), '42501', null,
  'a visitor cannot run api.purge_account');
select tests.reset_role();
select is(
  (select array_agg(p.oid::regprocedure::text order by 1) from pg_proc p
   where p.proname in ('purge_account', 'require_purge_due', 'forget', 'expire_evidence',
                       'forget_subjects')
     and (has_function_privilege('anon', p.oid, 'execute')
          or has_function_privilege('authenticated', p.oid, 'execute'))),
  null, 'no purge function is executable by anon or authenticated');
select is(
  (select array_agg(p.pronamespace::regnamespace::text || '.' || p.proname) from pg_proc p
   where p.proname in ('purge_account', 'require_purge_due', 'forget', 'expire_evidence',
                       'forget_subjects') and has_function_privilege('service_role', p.oid, 'execute')
     and (p.proname <> 'forget' or p.pronamespace = 'kernel'::regnamespace)),
  array['api.purge_account'], 'service_role can run api.purge_account and no step');
select throws_ok($$insert into kernel.purge_steps (sort, module, fn)
                   values (-1, 'kernel', 'kernel.forget(uuid)')$$, '23514', null,
  'no step can sort at or below the guard');

-- Only a deletion that is due ---------------------------------------------------------------

select tests.set_service();
select throws_ok(format('select api.purge_account(%L)', :'v_id'), 'kv:not_due',
  'an active account is not purged');
select tests.reset_role();
select identity.request_deletion(:'d_id');
select tests.set_service();
select throws_ok(format('select api.purge_account(%L)', :'d_id'), 'kv:not_due',
  'a deletion still in its grace period is not purged');
select tests.reset_role();
select is((select count(*)::int from content.posts where account_id = :'d_id'), 3,
  'a refused purge changes nothing');

-- The last admin is not purged (another admin stepped down after the request).
select tests.make_member() as id \gset x_
select tests.make_member() as id \gset x2_
insert into identity.roles (account_id, role) values (:'x_id', 'admin'), (:'x2_id', 'admin');
select identity.request_deletion(:'x_id');
delete from identity.roles where account_id = :'x2_id';
update identity.accounts set purge_at = now() - interval '1 minute'
where account_id in (:'x_id', :'d_id');
select tests.set_service();
select throws_ok(format('select api.purge_account(%L)', :'x_id'), 'kv:last_admin',
  'the last admin is not purged');
select tests.reset_role();

-- The purge ---------------------------------------------------------------------------------

select tests.set_service();
select lives_ok(format('select api.purge_account(%L)', :'d_id'), 'service_role purges a due account');
select tests.reset_role();

select is(pg_temp.hits(:'d_id'), '{}'::text[],
  'after the purge, the account id is in no column of any module or auth table');
select is(pg_temp.hits(:'da'),
  array['moderation.actions.subject_id', 'moderation.cases.subject_id',
        'moderation.evidence.snapshot'],
  'the member actor id is only in the kept moderation rows (its tombstone)');
select is((select count(*)::int from auth.users where id = :'d_id'), 0, 'the auth user is gone');
select is((select count(*)::int from auth.audit_log_entries), 1,
  'audit log rows naming the account are deleted; others stay');
select is((select array_agg(media_id) from media.media), array[:'mv']::uuid[],
  'the member''s media rows are deleted (Storage objects are K98''s)');

-- groups
select is(
  (select string_agg(a.account_id::text || '/' || m.role, ',' order by m.role)
   from groups.memberships m join actors.actors a using (actor_id) where m.group_id = :'g'),
  concat_ws(',', :'v_id' || '/member', :'w_id' || '/organizer', :'o_id' || '/owner'),
  'the longest-serving co-organizer owns the group');
select is((select state from groups.groups where group_id = :'h'), 'archived',
  'a group with no co-organizer is archived');
select is((select photo_media_id from groups.groups where group_id = :'g'), null,
  'the group photo the member uploaded is dropped');
select is(
  (select array_agg(event_type || ':' || (payload ->> 'group_id') order by event_type)
   from kernel.domain_events where event_type in ('group.owner_changed', 'group.archived')),
  array['group.archived:' || :'h', 'group.owner_changed:' || :'g'],
  'the handover and the archive are emitted');

-- actors
select is(
  (select string_agg(name || '/' || claimed::text, ',' order by name) from actors.pages
   where actor_id in (:'p', :'q', :'r')),
  'Bayou Press/false,Levee Club/false,Porch Radio/true',
  'a page with no manager left returns to unclaimed; one with a manager stays claimed');
select is((select count(*)::int from actors.claims), 1, 'the member''s claims are deleted');

-- content
select is((select string_agg(text, ',' order by text) from content.posts), 'vic-post',
  'every post the member wrote, as themselves or as a page, is deleted');
select is((select string_agg(text, ',' order by text) from content.comments), 'wes-on-vic',
  'the member''s comments, and comments on their posts, are deleted');
select is((select count(*)::int from content.reactions), 0,
  'reactions by the member and on their posts and comments are deleted');

-- messaging
select is(
  (select string_agg(c.kind || ':' || (select string_agg(m.text, ',' order by m.created_at)
                                       from messaging.messages m
                                       where m.conversation_id = c.conversation_id), ',')
   from messaging.conversations c),
  'group_chat:vic-chat,vic-after', 'the direct conversation is gone; the group chat keeps v''s messages');
select is((select count(*)::int from messaging.messages where conversation_id = :'gc2'), 0,
  'a group chat left with one person is deleted, with that person''s messages');
select is(
  (select last_read_message_id from messaging.read_cursors
   where conversation_id = :'gc' and actor_id = :'va'),
  :'vm'::uuid, 'a read cursor on the member''s message moves to the message before it');

-- events
select is(
  (select string_agg(title || '/' || coalesce(account_id::text, '-'), ',' order by title)
   from events.events),
  'Vic night/' || :'v_id',
  'every event the member made, as themselves or as a page, is deleted');

-- moderation
select is(
  (select string_agg(r.case_id::text, ',' order by r.case_id) from moderation.reports r),
  (select string_agg(x, ',' order by x) from unnest(array[:'c2', :'c3']) x),
  'reports filed by the member are deleted; reports about them are kept');
select is(
  (select string_agg(e.case_id::text || '/' || (e.tombstoned_at is not null)::text, ','
                     order by e.case_id) from moderation.evidence e),
  (select string_agg(x, ',' order by x) from unnest(array[
     :'c1' || '/false', :'c2' || '/true', :'c3' || '/true', :'c4' || '/false', :'c5' || '/true']) x),
  'evidence about the member, also as a page, is kept and marked with the purge time');
select is(
  (select array[jsonb_path_query_array(snapshot, '$.messages[*].text')::text,
                (snapshot::text like '%' || :'da' || '%')::text]
   from moderation.evidence where case_id = :'c4'),
  array['["vic-chat", "vic-after"]', 'false'],
  'the member''s messages leave the context of evidence about someone else''s message');
select is(
  (select count(*)::int from moderation.hidden_subjects where subject_id in (:'dp', :'dmsg'))
  + (select count(*)::int from moderation.screenings where subject_id = :'dp'), 0,
  'hidden marks and screenings of the member''s posts and messages are deleted');
select is(
  (select string_agg(action || '/' || coalesce(actor_account_id::text, '-') || '/'
                     || coalesce(subject_account_id::text, '-'), ',' order by action)
   from moderation.actions),
  'hide/-/' || :'v_id' || ',warn/' || :'v_id' || '/-',
  'the log keeps every action, with the member''s account id cleared');

-- A second run ------------------------------------------------------------------------------

select pg_temp.fingerprint() as fp \gset
select tests.set_service();
select lives_ok(format('select api.purge_account(%L)', :'d_id'), 'a second purge runs');
select tests.reset_role();
select is(pg_temp.fingerprint(), :'fp', 'a second purge changes nothing');

-- Retention ---------------------------------------------------------------------------------

update moderation.evidence set tombstoned_at = now() - interval '400 days' where case_id in (:'c2', :'c5');
select is(moderation.expire_evidence(), 2,
  'evidence past moderation.evidence_retention_days is deleted');
select is(
  (select string_agg(case_id::text, ',' order by case_id) from moderation.evidence),
  (select string_agg(x, ',' order by x) from unnest(array[:'c1', :'c3', :'c4']) x),
  'evidence within the retention period, or not about a purged member, stays');

select * from finish();
rollback;
