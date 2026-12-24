-- 0092: content the word filter holds waits in the moderators' queue, and
-- `restore` publishes it.
begin;
select plan(38);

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
select ok(pg_temp.act(:'m_id', :'c_id', 'restore') ~ '^\d+$', 'a moderator restores it');
select is(pg_temp.state(:'h_id'), '(published,)', 'which publishes it');
select is(pg_temp.sees(:'v_id', :'h_id'), 'post', 'everyone sees it now');
select is(pg_temp.events('post.published', 'post_id', :'h_id'), 'held:0 published:0',
  'post.published goes out again, now published');
select is(pg_temp.queue(:'m_id', 'global'), '', 'and the case is closed');
select is(pg_temp.edit(:'a_id', :'h_id', 'zzheld again'), 'held', 'a held word added later');
select is(split_part(pg_temp.cases(:'h_id'), ':', 1), '1', 'opens a new case');

-- Every other action leaves it held.
select ok(pg_temp.act(:'m_id', pg_temp.case_of(:'h_id'), 'dismiss') ~ '^\d+$', 'dismissing the case');
select is(array[pg_temp.state(:'h_id'), split_part(pg_temp.cases(:'h_id'), ':', 1)],
  array['(held,held_term)', '0'], 'closes it and publishes nothing');
select is(pg_temp.edit(:'a_id', :'h_id', 'Another try'), 'held', 'an edit after that');
select ok(pg_temp.act(:'m_id', pg_temp.case_of(:'h_id'), 'hide') ~ '^\d+$',
  'puts it in the queue again, where a moderator hides it');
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
select is(pg_temp.as_account(:'a_id', format(
    'select state from api.update_event(%L, ''{"description": "Bring beans"}'')',
    (select event_id from events.events where post_id = :'ev_id'))), 'held',
  'a change to the description alone keeps it held');
select is(pg_temp.cases(:'ev_id'),
  E'1:Supper\nBring zzheld rice\nThe hall|Supper\nBring beans\nThe hall',
  'and the case gets the new text');

select * from finish();
rollback;
