-- K47: editing a post keeps a revision; revisions are for moderators.
begin;
select plan(47);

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
  return sqlerrm;
end $$;

create function pg_temp.post(account uuid, acting_as uuid, body text, grp uuid default null)
returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
       text => %L, "group" => %L)', acting_as, body, grp))
$$;

-- An edit's (state, reason), or the error.
create function pg_temp.edit(account uuid, post uuid, body text, lang text default null)
returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select row(state, reason)::text from api.edit_post(post => %L, text => %L,
       content_language => %L)', post, body, lang))
$$;

-- The revisions a caller gets, as (revision, text, language) rows, or the error.
create function pg_temp.revs(account uuid, post uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(string_agg(row(revision, text, content_language)::text, '';''
       order by revision), ''none'') from api.get_revisions(%L)', post))
$$;

create function pg_temp.now_text(post uuid) returns text language sql as $$
  select row(text, content_language, state)::text from content.posts where post_id = post $$;

-- People: author, another member, a moderator, a page's two managers, a group organizer.
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset d_
select tests.make_member() as id \gset o_
select actors.actor_of(:'a_id') as id \gset aa_
insert into identity.roles (account_id, role) values (:'d_id', 'moderator');
-- Edits count as posts; leave room for this file's.
update kernel.config set value = '{"count": 50, "period_seconds": 86400}'
where key = 'moderation.limit_post_new';

select actors.upsert_organization('test', 'p1', 'Page One') as id \gset page_
insert into actors.page_roles (page_actor_id, account_id) values (:'page_id', :'a_id');

insert into groups.groups (name, visibility, join_policy)
values ('Day Birds', 'public', 'open') returning group_id as id \gset grp_
insert into groups.memberships (group_id, actor_id, role)
values (:'grp_id', :'aa_id', 'member'), (:'grp_id', actors.actor_of(:'o_id'), 'organizer');

select pg_temp.post(:'a_id', :'aa_id', 'Helo everyone') as id \gset post_

-- Editing ------------------------------------------------------------------------------
select is(pg_temp.edit(:'a_id', :'post_id', 'Hello everyone'), '(published,)',
  'the author fixes a typo');
select is(pg_temp.now_text(:'post_id'), '("Hello everyone",en,published)',
  'the post carries the new text');
select is(
  (select row(revision, text, content_language)::text from content.post_revisions
   where post_id = :'post_id'),
  '(1,"Helo everyone",en)', 'the previous text is kept as revision 1');
select is(
  pg_temp.as_account(:'m_id', format(
    'select row(text, edited_at is not null)::text from api.get_post(%L)', :'post_id')),
  '("Hello everyone",t)', 'readers get the new text and an edited time');
select is(
  (select row(payload ->> 'post_id', payload ->> 'revision', payload ->> 'state',
              payload ? 'text')::text
   from kernel.domain_events where event_type = 'post.edited'),
  row(:'post_id', '1', 'published', false)::text, 'post.edited carries ids, not text');
select is((select screening_state from content.posts where post_id = :'post_id'), 'pending',
  'an edit goes back to screening');

select is(pg_temp.edit(:'a_id', :'post_id', null, 'lou'), '(published,)',
  'the author changes only the content language');
select is(
  array[pg_temp.now_text(:'post_id'),
        (select row(text, content_language)::text from content.post_revisions
         where post_id = :'post_id' and revision = 2)],
  array['("Hello everyone",lou,published)', '("Hello everyone",en)'],
  'the text stays and revision 2 keeps the old language');
select coalesce(sum(count), 0)::integer as used from moderation.rate_counters
where account_id = :'a_id' and action_kind = 'post' \gset before_
select is(pg_temp.edit(:'a_id', :'post_id', '  Hello everyone ', 'lou'), '(published,)',
  'an edit that changes nothing is accepted');
select is((select count(*)::integer from content.post_revisions where post_id = :'post_id'), 2,
  'and keeps no revision');
select is(
  (select coalesce(sum(count), 0)::integer from moderation.rate_counters
   where account_id = :'a_id' and action_kind = 'post'),
  :before_used, 'and uses no post rate-limit slot');

insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
select id, :'a_id', 'post', 'posts', :'a_id' || '/' || id, 10, 10, 100
from (select gen_random_uuid() as id) g
returning media_id as id \gset photo_
select pg_temp.as_account(:'a_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''Look at this'', photo_ids => array[%L]::uuid[])', :'aa_id', :'photo_id'))
  as id \gset picpost_
select pg_temp.as_account(:'a_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     text => ''Read this'', link => ''https://example.org/a'')', :'aa_id')) as id \gset linkpost_
select is(
  array[pg_temp.edit(:'a_id', :'picpost_id', '   '), pg_temp.edit(:'a_id', :'linkpost_id', '')],
  array['(published,)', '(published,)'],
  'emptying the text of a post with a photo or a link is accepted');
select is(
  (select array_agg(text is null order by post_id) from content.posts
   where post_id in (:'picpost_id', :'linkpost_id')),
  array[true, true], 'and leaves those posts without text');

-- Low trust tier --------------------------------------------------------------------------
select tests.make_member() as id \gset l_
select actors.actor_of(:'l_id') as id \gset la_
select pg_temp.post(:'l_id', :'la_id', 'Before the warning') as id \gset lpost_
select pg_temp.post(:'l_id', :'la_id', 'Also before the warning') as id \gset lpost2_
insert into moderation.sanctions (account_id, kind) values (:'l_id', 'warning');
select is(
  array[pg_temp.edit(:'l_id', :'lpost_id', 'After the warning'),
        pg_temp.edit(:'l_id', :'lpost2_id', null, 'fr')],
  array['(held,held_for_review)', '(held,held_for_review)'],
  'a low-trust-tier account''s edit is held for review, a language-only edit too');

-- Screening ------------------------------------------------------------------------------
insert into moderation.word_filter (term, list) values ('zzblock', 'block'), ('zzheld', 'hold');
select count(*)::integer as n from kernel.domain_events where event_type = 'post.edited' \gset events_
select is(pg_temp.edit(:'a_id', :'post_id', 'zzblock words'), 'kv:blocked_term',
  'a blocked term is refused');
select is(
  array[(select count(*)::integer from content.post_revisions where post_id = :'post_id'),
        (select count(*)::integer from kernel.domain_events where event_type = 'post.edited')],
  array[2, :events_n], 'a blocked edit writes no revision and no post.edited');
select is(pg_temp.now_text(:'post_id'), '("Hello everyone",lou,published)',
  'and the post is unchanged');
select pg_temp.post(:'a_id', :'aa_id', 'Second post') as id \gset held_
select is(pg_temp.edit(:'a_id', :'held_id', 'zzheld words'), '(held,held_term)',
  'a held term holds the edited post and says why');
select is(
  array[pg_temp.as_account(:'m_id', format(
          'select coalesce(unavailable, ''post'') from api.get_post(%L)', :'held_id')),
        pg_temp.as_account(:'a_id', format(
          'select coalesce(unavailable, ''post'') from api.get_post(%L)', :'held_id'))],
  array['gone', 'post'], 'a held edit is visible to its author only');
select is(pg_temp.edit(:'a_id', :'held_id', 'Clean words'), '(held,)',
  'editing a held post clean does not release it; a moderator does');

-- Evidence ---------------------------------------------------------------------------------
select pg_temp.post(:'a_id', :'aa_id', 'Reported words') as id \gset rep_
select pg_temp.as_account(:'m_id', format(
  'select ''ok'' from (select api.report(''post'', %L, ''spam'')) x', :'rep_id')) as done \gset
select pg_temp.edit(:'a_id', :'rep_id', 'Changed words') as done \gset
select is(
  (select e.snapshot ->> 'text' from moderation.evidence e
   join moderation.cases c on c.case_id = e.case_id
   where c.subject_type = 'post' and c.subject_id = :'rep_id'),
  'Reported words', 'evidence taken before an edit keeps the old text');

-- Revisions are for moderators ---------------------------------------------------------------
select is(pg_temp.revs(:'d_id', :'post_id'),
  '(1,"Helo everyone",en);(2,"Hello everyone",en)', 'a moderator reads the revisions');
select is(
  array[pg_temp.revs(:'m_id', :'post_id'), pg_temp.revs(:'a_id', :'post_id')],
  array['kv:forbidden', 'kv:forbidden'], 'a member, the author included, cannot');
select is(pg_temp.as_account(:'m_id', 'select count(*)::text from content.post_revisions'),
  'permission denied for table post_revisions', 'nor read the table itself');
select is(pg_temp.revs(:'d_id', gen_random_uuid()), 'kv:not_found',
  'a moderator asking about no post gets not_found');
select pg_temp.post(:'a_id', :'aa_id', 'In the group', :'grp_id') as id \gset grppost_
select pg_temp.edit(:'a_id', :'grppost_id', 'In the group, edited') as done \gset
select is(
  array[pg_temp.revs(:'o_id', :'grppost_id'), pg_temp.revs(:'o_id', :'post_id')],
  array['(1,"In the group",en)', 'kv:forbidden'],
  'a group organizer reads revisions of the group''s posts only');

-- Who may edit ------------------------------------------------------------------------------
select is(pg_temp.edit(:'m_id', :'post_id', 'Mine now'), 'kv:not_found',
  'another member cannot edit the post');
select is(pg_temp.edit(:'m_id', :'post_id', 'Hello everyone', 'lou'), 'kv:not_found',
  'not even with an edit that changes nothing');
select pg_temp.post(:'a_id', :'page_id', 'News from the page') as id \gset pagepost_
insert into actors.page_roles (page_actor_id, account_id) values (:'page_id', :'m_id');
select is(
  array[pg_temp.edit(:'m_id', :'pagepost_id', 'Other manager'),
        pg_temp.edit(:'a_id', :'pagepost_id', 'News from the page, fixed')],
  array['kv:not_found', '(published,)'],
  'a page post: the account that wrote it edits it, a second manager cannot');
delete from actors.page_roles where page_actor_id = :'page_id' and account_id = :'a_id';
select is(
  array[pg_temp.edit(:'a_id', :'pagepost_id', 'Again'),
        pg_temp.edit(:'a_id', :'pagepost_id', 'News from the page, fixed')],
  array['kv:forbidden', 'kv:forbidden'],
  'nor the writer once they no longer manage the page, even changing nothing');
delete from groups.memberships where group_id = :'grp_id' and actor_id = :'aa_id';
select is(pg_temp.edit(:'a_id', :'grppost_id', 'After leaving'), 'kv:forbidden',
  'nor a group post once the author has left the group');
insert into groups.groups (name, visibility, join_policy)
values ('Night Birds', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.memberships (group_id, actor_id, role) values (:'priv_id', :'aa_id', 'member');
select pg_temp.post(:'a_id', :'aa_id', 'In the private group', :'priv_id') as id \gset privpost_
delete from groups.memberships where group_id = :'priv_id' and actor_id = :'aa_id';
select is(pg_temp.edit(:'a_id', :'privpost_id', 'After leaving'), 'kv:not_found',
  'after leaving a private group its post is out of sight: not_found');

select tests.make_member() as id \gset v_
select pg_temp.post(:'v_id', actors.actor_of(:'v_id'), 'Before going inactive') as id \gset vpost_
update actors.actors set status = 'inactive' where actor_id = actors.actor_of(:'v_id');
select is(pg_temp.edit(:'v_id', :'vpost_id', 'While inactive'), 'kv:not_found',
  'an author whose actor is inactive gets not_found: the post is out of sight');

-- Refused -----------------------------------------------------------------------------------
select is(
  array[pg_temp.edit(:'a_id', :'post_id', repeat('x', 5000)),
        pg_temp.edit(:'a_id', :'post_id', 'Hello everyone')],
  array['(published,)', '(published,)'], 'text of 5000 characters is accepted');
-- From here on every edit is refused or changes nothing.
select count(*)::integer as n from content.post_revisions \gset revs_
select count(*)::integer as n from kernel.domain_events where event_type = 'post.edited' \gset events_
select is(
  array[pg_temp.edit(:'a_id', :'post_id', null, null),
        pg_temp.edit(:'a_id', :'post_id', 'Hi', 'de'),
        pg_temp.edit(:'a_id', :'post_id', '   ')],
  array['kv:invalid', 'kv:invalid', 'kv:invalid'],
  'nothing to change, an unknown language or emptying a text-only post is refused');
select is(pg_temp.edit(:'a_id', :'post_id', repeat('x', 5001)), 'kv:invalid',
  'text over 5000 characters is refused');
select is(pg_temp.edit(:'a_id', gen_random_uuid(), 'Hi'), 'kv:not_found', 'no such post');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('post', :'post_id');
select is(
  array[pg_temp.edit(:'a_id', :'post_id', 'Hidden'),
        pg_temp.edit(:'a_id', :'post_id', 'Hello everyone', 'lou')],
  array['kv:not_found', 'kv:not_found'],
  'a hidden post cannot be edited, even changing nothing');
delete from moderation.hidden_subjects where subject_id = :'post_id';
select pg_temp.as_account(:'a_id', format(
  'select ''ok'' from (select api.delete_post(%L)) x', :'held_id')) as done \gset
select is(
  array[pg_temp.edit(:'a_id', :'held_id', 'Back'), pg_temp.edit(:'a_id', :'held_id', 'Clean words')],
  array['kv:not_found', 'kv:not_found'],
  'a deleted post cannot be edited, even changing nothing');
select is(pg_temp.revs(:'d_id', :'held_id'),
  '(1,"Second post",en);(2,"zzheld words",en)',
  'a moderator still reads the revisions of a deleted post');

update kernel.config set value = '{"count": 0, "period_seconds": 3600}'
where key in ('moderation.limit_post_new', 'moderation.limit_post_standard');
select is(pg_temp.edit(:'a_id', :'post_id', 'Once more'), 'kv:rate_limited',
  'edits count against the post limit');
select is(pg_temp.edit(:'a_id', :'post_id', 'Hello everyone', 'lou'), '(published,)',
  'an edit that changes nothing needs no rate-limit slot');
update kernel.config set value = '{"count": 50, "period_seconds": 86400}'
where key in ('moderation.limit_post_new', 'moderation.limit_post_standard');

insert into moderation.sanctions (account_id, kind, until)
values (:'a_id', 'suspension', now() + interval '3 days');
select is(pg_temp.edit(:'a_id', :'post_id', 'Suspended'), 'kv:suspended',
  'under a suspension a member cannot edit');
delete from moderation.sanctions where account_id = :'a_id';
select identity.advance(:'d_id', 'suspend') as done \gset
select is(pg_temp.revs(:'d_id', :'post_id'), 'kv:not_active',
  'a moderator whose access is suspended cannot read revisions');
select identity.advance(:'a_id', 'suspend') as done \gset
select is(pg_temp.edit(:'a_id', :'post_id', 'Inactive'), 'kv:not_active',
  'an account whose access is suspended cannot edit');
select is(
  array[(select count(*)::integer from content.post_revisions),
        (select count(*)::integer from kernel.domain_events where event_type = 'post.edited')],
  array[:revs_n, :events_n], 'refused edits write no revision and no post.edited');

select ok(
  not has_function_privilege('anon', 'api.edit_post(uuid,text,text)', 'execute')
  and not has_function_privilege('anon', 'api.get_revisions(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'content.edit_post(uuid,uuid,text,text)', 'execute'),
  'visitors cannot edit or read revisions, and members only through api');

select * from finish();
rollback;
