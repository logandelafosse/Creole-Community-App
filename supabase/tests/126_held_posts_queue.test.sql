-- 0092: held content waits in the moderators' queue, and
-- `restore` publishes it.
begin;
select plan(64);
-- The events here are years ahead.
update kernel.config set value = '36500' where key = 'events.max_days_ahead';

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
create function pg_temp.post(account uuid, body text, grp uuid default null) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
       text => %L, "group" => %L)', actors.actor_of(account), body, grp)) $$;
create function pg_temp.comment(account uuid, post uuid, body text) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select comment_id::text from api.add_comment(post => %L, text => %L, acting_as => %L)',
    post, body, actors.actor_of(account))) $$;
create function pg_temp.edit(account uuid, post uuid, body text, lang text default null)
returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select state from api.edit_post(post => %L, text => %L, content_language => %L)',
    post, body, lang)) $$;
create function pg_temp.act(account uuid, id uuid, action text) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select api.act(%L, %L, ''A note'')::text', jsonb_build_object('case_id', id), action)) $$;
-- Restore as the case screen does: `seen` is the newest evidence the moderator read.
create function pg_temp.newest(id uuid) returns text language sql as $$
  select max(taken_at)::text from moderation.evidence where case_id = id $$;
create function pg_temp.restore(account uuid, id uuid, seen text) returns text language sql as $$
  select pg_temp.as_account(account, format('select api.act(%L, ''restore'', ''A note'')::text',
    jsonb_build_object('case_id', id, 'seen', seen))) $$;
create function pg_temp.queue(account uuid, kind text, scope uuid default null) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(string_agg(case_id::text, '' '' order by opened_at, case_id), '''')
     from api.list_queue(%L, %L)', kind, scope)) $$;
create function pg_temp.case_of(id uuid) returns uuid language sql as $$
  select case_id from moderation.cases where subject_id = id and state = 'open' $$;
-- Open cases and the evidence of all cases on a subject, the texts oldest first.
create function pg_temp.cases(id uuid) returns text language sql as $$
  select (select count(*) from moderation.cases c where c.subject_id = id and c.state = 'open')
    || ':' || coalesce((select string_agg(e.snapshot ->> 'text', '|' order by e.taken_at)
                        from moderation.evidence e join moderation.cases c using (case_id)
                        where c.subject_id = id), '') $$;
create function pg_temp.state(id uuid) returns text language sql as $$
  select row(state, hold_reason)::text from (
    select post_id as x, state, hold_reason from content.posts
    union all select comment_id, state, hold_reason from content.comments) q where x = id $$;
create function pg_temp.sees(account uuid, post uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(unavailable, ''post'') from api.get_post(%L)', post)) $$;
-- post.published or comment.created about one subject, as state:recipients, oldest first.
create function pg_temp.events(kind text, key text, subject uuid) returns text language sql as $$
  select string_agg(coalesce(payload ->> 'state', '-') || ':'
                    || jsonb_array_length(coalesce(payload -> 'recipients', '[]')), ' ' order by id)
  from kernel.domain_events where event_type = kind and payload ->> key = subject::text $$;

-- An author, a viewer, a moderator, and an organizer of a group the author is in.
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset v_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset o_
insert into identity.roles (account_id, role) values (:'m_id', 'moderator');
insert into groups.groups (name, visibility, join_policy)
values ('Porch', 'public', 'open') returning group_id as id \gset g_
insert into groups.memberships (group_id, actor_id, role) values
  (:'g_id', actors.actor_of(:'o_id'), 'organizer'), (:'g_id', actors.actor_of(:'a_id'), 'member');
insert into moderation.word_filter (term, list) values ('zzheld', 'hold');

-- A post -------------------------------------------------------------------------------
select pg_temp.post(:'a_id', 'Plain words') as id \gset p_
select is(pg_temp.cases(:'p_id'), '0:', 'a post that is not held opens no case');
select pg_temp.post(:'a_id', 'Some zzheld words') as id \gset h_
select is(pg_temp.state(:'h_id'), '(held,held_term)', 'the word filter holds the post');
select is(pg_temp.cases(:'h_id'), '1:Some zzheld words', 'and a case opens with the text');
select is(
  (select row(scope_kind, scope_id, subject_type)::text from moderation.cases
   where subject_id = :'h_id'), '(global,,post)', 'in the global queue');
select is(
  (select count(*)::integer from kernel.domain_events where event_type = 'case.opened'
     and payload ->> 'case_id' = pg_temp.case_of(:'h_id')::text), 1, 'case.opened goes out');
select is(pg_temp.queue(:'m_id', 'global'), pg_temp.case_of(:'h_id')::text,
  'a moderator finds it in the queue');
select is(pg_temp.queue(:'v_id', 'global'), 'kv:forbidden', 'and nobody else reads the queue');
select is(array[pg_temp.sees(:'a_id', :'h_id'), pg_temp.sees(:'v_id', :'h_id')],
  array['post', 'gone'], 'until then only its author sees the post');

-- An edit while it waits: the moderator gets the new text too.
select is(pg_temp.edit(:'a_id', :'h_id', 'Clean words now'), 'held', 'an edit keeps it held');
select is(pg_temp.cases(:'h_id'), '1:Some zzheld words|Clean words now',
  'the same case gets the new text');
select is(
  pg_temp.as_account(:'m_id', format(
    'select api.get_case(%L) #>> ''{evidence,-1,snapshot,text}''', pg_temp.case_of(:'h_id'))),
  'Clean words now', 'as its last evidence');
select is(pg_temp.edit(:'a_id', :'h_id', 'Clean words now'), 'held', 'an edit that changes nothing');
select is(pg_temp.cases(:'h_id'), '1:Some zzheld words|Clean words now', 'adds nothing');

-- Publishing it.
select pg_temp.case_of(:'h_id') as id \gset c_
select is(pg_temp.act(:'v_id', :'c_id', 'restore'), 'kv:forbidden', 'a member cannot publish it');
select is(pg_temp.act(:'a_id', :'c_id', 'restore'), 'kv:forbidden', 'nor can its author');
select is(pg_temp.state(:'h_id'), '(held,held_term)', 'so it stays held');
select pg_temp.newest(:'c_id') as seen \gset
select is(pg_temp.act(:'m_id', :'c_id', 'restore'), 'kv:conflict',
  'a moderator who does not say what they read cannot publish edited text');
select is(pg_temp.edit(:'a_id', :'h_id', 'Changed at the last moment'), 'held', 'it changes again');
select is(pg_temp.restore(:'m_id', :'c_id', :'seen'), 'kv:conflict',
  'nor can one who read it before the last edit');
select is(pg_temp.restore(:'m_id', :'c_id', 'yesterday-ish'), 'kv:invalid', 'seen must be a time');
select is(pg_temp.restore(:'m_id', :'c_id', '2026-01-01 00:00 Foo/Bar'), 'kv:invalid',
  'with a real time zone');
select is(pg_temp.restore(:'v_id', :'c_id', :'seen'), 'kv:forbidden',
  'someone who is no moderator learns nothing of the edit');
select is(pg_temp.state(:'h_id'), '(held,held_term)', 'so it is still held');
select ok(pg_temp.restore(:'m_id', :'c_id', pg_temp.newest(:'c_id')) ~ '^\d+$',
  'a moderator who read the newest text restores it');
select is(pg_temp.state(:'h_id'), '(published,)', 'which publishes it');
select is(pg_temp.sees(:'v_id', :'h_id'), 'post', 'everyone sees it now');
select is(pg_temp.events('post.published', 'post_id', :'h_id'), 'held:0 published:0',
  'post.published goes out again, now published');
select is(pg_temp.queue(:'m_id', 'global'), '', 'and the case is closed');
select is(pg_temp.edit(:'a_id', :'h_id', 'zzheld again'), 'held', 'a held word added later');
select is(split_part(pg_temp.cases(:'h_id'), ':', 1), '1', 'opens a new case');
select is(pg_temp.restore(:'m_id', :'c_id', 'infinity'), 'kv:conflict',
  'which must be decided itself, not through the closed one');

-- It leaves the queue published or hidden (0113, 142).
select is(pg_temp.act(:'m_id', pg_temp.case_of(:'h_id'), 'dismiss'), 'kv:conflict',
  'its case can''t be dismissed');
select is(array[pg_temp.state(:'h_id'), split_part(pg_temp.cases(:'h_id'), ':', 1)],
  array['(held,held_term)', '1'], 'so it stays held and in the queue');
select is(pg_temp.edit(:'a_id', :'h_id', 'Another try'), 'held', 'an edit after that');
select ok(pg_temp.act(:'m_id', pg_temp.case_of(:'h_id'), 'hide') ~ '^\d+$',
  'adds its text to the case, and a moderator hides it');
select is(pg_temp.state(:'h_id'), '(held,held_term)', 'and hiding publishes nothing');

-- A comment ------------------------------------------------------------------------------
select pg_temp.comment(:'v_id', :'p_id', 'A zzheld comment') as id \gset cm_
select is(array[pg_temp.state(:'cm_id'), pg_temp.cases(:'cm_id')],
  array['(held,held_term)', '1:A zzheld comment'], 'a held comment opens a case with its text');
select ok(pg_temp.act(:'m_id', pg_temp.case_of(:'cm_id'), 'restore') ~ '^\d+$',
  'a moderator restores it');
select is(pg_temp.state(:'cm_id'), '(published,)', 'which publishes it');
select is(pg_temp.events('comment.created', 'comment_id', :'cm_id'), 'held:0 published:1',
  'and the post''s author is told of the comment only then');

-- A group's post waits in the group's queue too -------------------------------------------
select pg_temp.post(:'a_id', 'zzheld in the group', :'g_id') as id \gset gp_
select is(pg_temp.queue(:'o_id', 'group', :'g_id'), pg_temp.case_of(:'gp_id')::text,
  'an organizer finds a held group post in the group''s queue');
select ok(pg_temp.act(:'o_id', pg_temp.case_of(:'gp_id'), 'restore') ~ '^\d+$',
  'and can publish it');
select is(pg_temp.state(:'gp_id'), '(published,)', 'as a moderator can');

-- An event ---------------------------------------------------------------------------------
select pg_temp.as_account(:'a_id', format('select post_id::text from api.create_event(%L)',
  '{"title": "Supper", "description": "Bring zzheld rice", "starts_at": "2031-01-11T12:00:00Z",
    "time_zone": "America/Chicago", "mode": "in_person", "place": "The hall",
    "content_language": "en"}'::jsonb)) as id \gset ev_
select is(pg_temp.cases(:'ev_id'), E'1:Supper\nBring zzheld rice\nThe hall',
  'a held event''s case holds its title, description and place');
select event_id as id from events.events where post_id = :'ev_id' \gset e_
select is(pg_temp.as_account(:'a_id', format(
    'select state from api.update_event(%L, ''{"description": "Bring beans"}'')',
    :'e_id')), 'held',
  'a change to the description alone keeps it held');
select is(pg_temp.cases(:'ev_id'),
  E'1:Supper\nBring zzheld rice\nThe hall|Supper\nBring beans\nThe hall',
  'and the case gets the new text');

select is(pg_temp.as_account(:'a_id', format(
    'select state from api.update_event(%L, ''{"mode": "online", "online_url": "https://example.com/a"}'')', :'e_id')),
  'held', 'the event moves online');
select is(pg_temp.as_account(:'a_id', format(
    'select state from api.update_event(%L, ''{"online_url": "https://example.com/new"}'')', :'e_id')),
  'held', 'and then only its link changes');
select ok(pg_temp.cases(:'ev_id') like '%https://example.com/new', 'which reaches the case too');

-- A page two people manage: one writes the event, the other edits in the held word -------
insert into actors.actors (kind) values ('page') returning actor_id as pg \gset
insert into actors.pages (actor_id, name, claimed) values (:'pg', 'Porch Radio', true);
insert into actors.page_roles (page_actor_id, account_id) values (:'pg', :'a_id'), (:'pg', :'v_id');
select pg_temp.as_account(:'a_id', format('select post_id::text from api.create_event(%L)',
  jsonb_build_object('title', 'On air', 'starts_at', '2031-02-11T12:00:00Z', 'acting_as', :'pg',
    'time_zone', 'America/Chicago', 'mode', 'in_person', 'place', 'The porch',
    'content_language', 'en'))) as id \gset pe_
select event_id as id from events.events where post_id = :'pe_id' \gset pe_ev_
select is(pg_temp.as_account(:'v_id', format(
    'select state from api.update_event(%L, ''{"title": "zzheld on air"}'')', :'pe_ev_id')), 'held',
  'another manager''s edit holds the event');
select is(pg_temp.cases(:'pe_id'), E'1:zzheld on air\nThe porch',
  'and the case has the text, though that manager can''t read the held post');
select ok(pg_temp.act(:'m_id', pg_temp.case_of(:'pe_id'), 'hide') ~ '^\d+$', 'hidden,');
select is(pg_temp.as_account(:'a_id', format(
    'select state from api.update_event(%L, ''{"title": "Still zzheld"}'')', :'pe_ev_id')), 'held',
  'then edited by its author');
select ok(pg_temp.cases(:'pe_id') like E'1:%|Still zzheld\nThe porch', 'it is in the queue with its text');

-- Held for its author's recent warning --------------------------------------------------------
create function pg_temp.pass(id uuid, body text) returns text language sql as $$
  select moderation.record_screening('post', id, moderation.text_hash(body), '{"outcome": "pass"}') $$;
select tests.make_member() as id \gset w_
select pg_temp.post(:'w_id', 'Before a warning') as id \gset r_
select pg_temp.as_account(:'v_id', format('select api.report(''post'', %L, ''spam'')::text', :'r_id')) as _ \gset
insert into moderation.sanctions (account_id, kind) values (:'w_id', 'warning');
select pg_temp.post(:'w_id', 'After a warning') as id \gset w1_
select is(array[pg_temp.state(:'w1_id'), pg_temp.cases(:'w1_id')],
  array['(held,held_for_review)', '1:After a warning'], 'a post after a warning opens a case too');
select is(pg_temp.pass(:'w1_id', 'After a warning'), 'passed', 'a screening pass');
select is(array[pg_temp.state(:'w1_id'), pg_temp.cases(:'w1_id')],
  array['(published,)', '0:After a warning'], 'publishes it and closes its case');
select is(
  (select count(*)::integer from kernel.domain_events where event_type = 'case.closed'
     and payload ->> 'case_id' = (select case_id::text from moderation.cases where subject_id = :'w1_id')),
  1, 'case.closed goes out');
select is(pg_temp.edit(:'w_id', :'r_id', 'Unread words'), 'held', 'a reported post is edited and held');
select is(pg_temp.act(:'m_id', pg_temp.case_of(:'r_id'), 'restore'), 'kv:conflict',
  'the moderator who read the report cannot publish the new text');
select is(pg_temp.pass(:'r_id', 'Unread words'), 'passed', 'a screening pass');
select is(array[pg_temp.state(:'r_id'), split_part(pg_temp.cases(:'r_id'), ':', 1)],
  array['(published,)', '1'], 'publishes it, but the report still waits for a moderator');

-- A case a moderator reopened is theirs to close.
select pg_temp.post(:'a_id', 'zzheld once more') as id \gset ro_
select pg_temp.case_of(:'ro_id') as id \gset roc_
select pg_temp.act(:'m_id', :'roc_id', 'restore') as _, pg_temp.act(:'m_id', :'roc_id', 'reopen') as _r \gset
select is(pg_temp.pass(:'ro_id', 'zzheld once more'), 'passed', 'a pass after a reopen');
select is(split_part(pg_temp.cases(:'ro_id'), ':', 1), '1', 'leaves the reopened case open');

select * from finish();
rollback;
