-- 0100: moderators, admins and a group's organizers still see a member who blocks them.
-- Cal is that member, with posts and comments outside groups, in a public group and in a
-- private one. Every viewer below is blocked by Cal; each check reads what they see.
begin;
select plan(63);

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

create temp table who (name text primary key, account uuid not null, actor uuid);
insert into who (name, account)
select n, tests.make_member()
from unnest(array['cal', 'mod', 'admin', 'owner', 'organizer', 'other_owner', 'member',
                  'former', 'suspended', 'away_mod']) n;
update who set actor = actors.actor_of(account);
update actors.member_profiles m set display_name = initcap(w.name) from who w where w.actor = m.actor_id;
create function pg_temp.id(name text) returns uuid
language sql as $$ select w.account from who w where w.name = id.name $$;
create function pg_temp.actor(name text) returns uuid
language sql as $$ select w.actor from who w where w.name = actor.name $$;

insert into identity.roles (account_id, role) values
  (pg_temp.id('mod'), 'moderator'), (pg_temp.id('admin'), 'admin'),
  (pg_temp.id('former'), 'moderator'), (pg_temp.id('suspended'), 'moderator'),
  (pg_temp.id('away_mod'), 'moderator');

insert into groups.groups (name, visibility, join_policy) values ('Porch', 'public', 'open')
returning group_id as pub \gset
insert into groups.groups (name, visibility, join_policy) values ('Kitchen', 'private', 'approval')
returning group_id as priv \gset
insert into groups.groups (name, visibility, join_policy) values ('Garden', 'public', 'open')
returning group_id as other \gset
insert into groups.memberships (group_id, actor_id, role)
select g, pg_temp.actor(n), r
from (values (:'pub'::uuid, 'owner', 'owner'), (:'pub', 'organizer', 'organizer'),
             (:'pub', 'cal', 'member'), (:'pub', 'member', 'member'), (:'pub', 'mod', 'member'),
             (:'pub', 'former', 'member'), (:'pub', 'suspended', 'member'),
             (:'pub', 'other_owner', 'member'),
             (:'priv', 'owner', 'owner'), (:'priv', 'cal', 'member'), (:'priv', 'member', 'member'),
             (:'priv', 'mod', 'member'),
             (:'other', 'other_owner', 'owner'), (:'other', 'cal', 'member')) v (g, n, r);

create function pg_temp.post(author text, body text, in_group uuid default null) returns uuid
language sql as $$
  insert into content.posts (author_actor_id, account_id, text, group_id, content_language)
  values (pg_temp.actor(author), pg_temp.id(author), body, in_group, 'en') returning post_id
$$;
select pg_temp.post('cal', 'cal open') as open_post, pg_temp.post('cal', 'cal pub', :'pub') as pub_post,
  pg_temp.post('cal', 'cal priv', :'priv') as priv_post,
  pg_temp.post('mod', 'mod open') as mod_post,
  -- Two posts by someone nobody blocks, with a comment by Cal on each.
  pg_temp.post('away_mod', 'thread open') as thread_open,
  pg_temp.post('away_mod', 'thread pub', :'pub') as thread_pub \gset
insert into content.comments (post_id, author_actor_id, account_id, text)
select t, pg_temp.actor('cal'), pg_temp.id('cal'), 'cal comment'
from unnest(array[:'thread_open', :'thread_pub']::uuid[]) t;

-- Cal's posts as the viewer reads them, through the view and the group's timeline.
create function pg_temp.posts(viewer text) returns text
language sql as $$
  select pg_temp.as_account(pg_temp.id(viewer), format(
    'select coalesce(string_agg(text, '','' order by text), '''') from content.posts_visible
     where author_actor_id = %L', pg_temp.actor('cal')))
$$;
create function pg_temp.members(viewer text, in_group uuid) returns text
language sql as $$
  select pg_temp.as_account(pg_temp.id(viewer), format(
    'select count(*)::text from api.group_members(%L) where actor_id = %L', in_group,
    pg_temp.actor('cal')))
$$;
-- Comments the viewer is shown on a thread, and the number its post says.
create function pg_temp.comments(viewer text, thread uuid) returns text
language sql as $$
  select pg_temp.as_account(pg_temp.id(viewer), format(
    'select (select count(*) from api.list_comments(%1$L)) || '' of '' || comment_count
     from api.get_post(%1$L)', thread))
$$;
-- Rows of: the profile, its counts, and its posts or the refusal.
create function pg_temp.profile(viewer text) returns text
language sql as $$
  select pg_temp.as_account(pg_temp.id(viewer), format(
      'select (select count(*) from api.actor_view where actor_id = %1$L)::text
         || '' '' || (select count(*) from api.follow_counts(%1$L))', pg_temp.actor('cal')))
    || ' ' || pg_temp.as_account(pg_temp.id(viewer), format(
      'select count(*)::text from api.get_timeline(''actor'', %L)', pg_temp.actor('cal')))
$$;
create function pg_temp.call(who text, fn text, whom text) returns text
language sql as $$
  select pg_temp.as_account(pg_temp.id(who), format(
    'select ''ok'' from (select api.%s(%L)) x', fn, pg_temp.actor(whom)))
$$;

-- Before any block everyone sees the same.
select is(pg_temp.posts('mod'), 'cal open,cal priv,cal pub', 'before a block: a moderator in both groups');
select is(pg_temp.posts('member'), 'cal open,cal priv,cal pub', 'and a member of both');
select is(pg_temp.posts('organizer'), 'cal open,cal pub', 'an organizer, who is not in the private group');

select is(string_agg(pg_temp.call('cal', 'block', w.name), ',' order by w.name), 'ok,ok,ok,ok,ok,ok,ok,ok',
  'Cal blocks them all')
from who w where w.name not in ('cal', 'away_mod');

-- Posts ---------------------------------------------------------------------------------

select is(pg_temp.posts('mod'), 'cal open,cal priv,cal pub', 'a moderator still sees the posts');
select is(pg_temp.posts('admin'), 'cal open,cal pub', 'an admin too, but not a private group they are not in');
select is(pg_temp.posts('owner'), 'cal priv,cal pub', 'a group''s owner sees those in their groups only');
select is(pg_temp.posts('organizer'), 'cal pub', 'so does an organizer');
select is(pg_temp.posts('other_owner'), '', 'the owner of another group sees none of them');
select is(pg_temp.posts('member'), '', 'an ordinary member sees none, as before');
select is(
  pg_temp.as_account(pg_temp.id('mod'),
    'select count(*)::text from api.get_timeline(''everyone'') where text like ''cal %'''),
  '2', 'the moderator''s Everyone timeline has the two public ones');
select is(
  pg_temp.as_account(pg_temp.id('organizer'), format(
    'select count(*)::text from api.get_timeline(''group'', %L) where text = ''cal pub''', :'pub')),
  '1', 'and the organizer''s group timeline has the one in the group');
select is(
  pg_temp.as_account(pg_temp.id('admin'), format('select unavailable from api.get_post(%L)', :'open_post')),
  null, 'the post opens for an admin');
select is(
  pg_temp.as_account(pg_temp.id('member'), format('select unavailable from api.get_post(%L)', :'open_post')),
  'gone', 'and is gone for a member');

-- The person who blocked sees nothing of the staff member.
select is(
  pg_temp.as_account(pg_temp.id('cal'), format(
    'select count(*)::text from content.posts_visible where post_id = %L', :'mod_post')),
  '0', 'Cal does not see the moderator''s post');
select is(
  pg_temp.as_account(pg_temp.id('cal'), format(
    'select count(*)::text from api.group_members(%L) where actor_id = %L', :'pub', pg_temp.actor('mod'))),
  '0', 'nor the moderator in the member list');
select is(
  pg_temp.as_account(pg_temp.id('cal'), format(
    'select count(*)::text from api.actor_view where actor_id = %L', pg_temp.actor('mod'))),
  '0', 'nor the moderator''s profile');

-- Comments ------------------------------------------------------------------------------

select is(pg_temp.comments('mod', :'thread_open'), '1 of 1', 'a moderator sees the comment, and the count agrees');
select is(pg_temp.comments('organizer', :'thread_pub'), '1 of 1', 'an organizer sees one in their group');
select is(pg_temp.comments('organizer', :'thread_open'), '0 of 0', 'but not one outside it');
select is(pg_temp.comments('member', :'thread_pub'), '0 of 0', 'a member sees neither');

-- Member lists --------------------------------------------------------------------------

select is(pg_temp.members('owner', :'pub'), '1', 'the owner sees Cal in the member list');
select is(pg_temp.members('organizer', :'pub'), '1', 'an organizer too');
select is(pg_temp.members('mod', :'pub'), '1', 'and a moderator who is in the group');
select is(pg_temp.members('owner', :'priv'), '1', 'in a private group the same');
select is(pg_temp.members('member', :'pub'), '0', 'a member does not');
select is(pg_temp.members('other_owner', :'pub'), '0', 'nor does the owner of another group');
select is(pg_temp.members('admin', :'priv'), 'kv:forbidden', 'and nobody reads the list of a group they are not in');

-- The profile ---------------------------------------------------------------------------

select is(pg_temp.profile('mod'), '1 1 3', 'the profile, its counts and posts open for a moderator');
select is(pg_temp.profile('admin'), '1 1 2', 'and an admin');
select is(pg_temp.profile('owner'), '0 0 kv:not_found', 'not for a group''s owner: a profile is not in a group');
select is(pg_temp.profile('member'), '0 0 kv:not_found', 'nor for a member');
select is(
  pg_temp.as_account(pg_temp.id('mod'), format(
    'select count(*)::text from api.actor_groups(%L)', pg_temp.actor('cal'))),
  '3', 'a moderator sees the groups on it');
select is(
  pg_temp.as_account(pg_temp.id('member'), format(
    'select count(*)::text from api.actor_groups(%L)', pg_temp.actor('cal'))),
  '0', 'which a member of two of them does not');
select is(
  pg_temp.as_account(pg_temp.id('owner'), format(
    'select count(*)::text from api.actor_groups(%L)', pg_temp.actor('cal'))),
  '0', 'nor their owner');
select pg_temp.call('cal', 'follow', 'away_mod') as done \gset
select is(
  pg_temp.as_account(pg_temp.id('mod'), format(
    'select count(*)::text from api.following(%L)', pg_temp.actor('cal'))),
  '1', 'and whom Cal follows');
select is(
  pg_temp.as_account(pg_temp.id('member'), format(
    'select count(*)::text from api.following(%L)', pg_temp.actor('cal'))),
  '0', 'which a member does not');

-- The rest of the block stays -----------------------------------------------------------

select is(pg_temp.call('mod', 'follow', 'cal'), 'kv:not_found', 'a moderator cannot follow Cal');
select is(pg_temp.as_account(pg_temp.id('mod'), format('select api.can_message(%L)::text', pg_temp.actor('cal'))),
  'false', 'or message them');
select is(
  pg_temp.as_account(pg_temp.id('mod'), format(
    'select state from api.add_comment(%L, ''Hello'', %L)', :'open_post', pg_temp.actor('mod'))),
  'kv:not_found', 'or comment on their post');

-- The same through a page they manage, which Cal has not blocked.
insert into actors.actors (kind) values ('page') returning actor_id as page \gset
insert into actors.pages (actor_id, name) values (:'page', 'Porch page');
insert into actors.page_roles (page_actor_id, account_id)
values (:'page', pg_temp.id('mod')), (:'page', pg_temp.id('organizer')),
       (:'page', pg_temp.id('away_mod'));
create function pg_temp.page_comment(who text, on_post uuid, page uuid) returns text
language sql as $$
  select pg_temp.as_account(pg_temp.id(who), format(
    'select state from api.add_comment(%L, ''Hello'', %L)', on_post, page))
$$;
select is(pg_temp.page_comment('mod', :'open_post', :'page'), 'kv:not_found',
  'nor can a moderator comment on it as a page they manage');
select is(pg_temp.page_comment('mod', :'pub_post', :'page'), 'kv:not_found', 'in a group either');
select is(pg_temp.page_comment('organizer', :'pub_post', :'page'), 'kv:not_found',
  'nor a group''s organizer');
select is(pg_temp.page_comment('mod', :'thread_open', :'page'), 'published',
  'the page still comments on a post by someone else');
select is(pg_temp.page_comment('away_mod', :'open_post', :'page'), 'published',
  'and on Cal''s, when written by a manager Cal has not blocked');

-- A comment held since before the block passes its screening: Cal is not told of it.
create function pg_temp.told_on_release(who text, as_actor uuid) returns jsonb
language plpgsql as $$
declare
  held uuid;
begin
  insert into content.comments (post_id, author_actor_id, account_id, text, state, hold_reason)
  select p.post_id, as_actor, pg_temp.id(who), 'Held', 'held', 'held_for_review'
  from content.posts p where p.text = 'cal pub'
  returning comment_id into held;
  perform content.release_comment(held);
  return (select jsonb_agg(r -> 'account') from kernel.domain_events e,
            jsonb_array_elements(e.payload -> 'recipients') r
          where e.event_type = 'comment.created' and e.payload ->> 'comment_id' = held::text);
end $$;
select is(pg_temp.told_on_release('mod', :'page'), null, 'not one a moderator wrote as their page');
select is(pg_temp.told_on_release('organizer', :'page'), null, 'nor an organizer''s');
select is(pg_temp.told_on_release('away_mod', :'page'), jsonb_build_array(pg_temp.id('cal')),
  'only one by a manager Cal has not blocked');

-- The same outside groups, when another moderator publishes the held comment from the queue.
create function pg_temp.told_on_restore(who text, as_actor uuid, restorer text) returns text
language plpgsql as $$
declare
  held uuid;
  answer text;
begin
  insert into content.comments (post_id, author_actor_id, account_id, text, state, hold_reason)
  select p.post_id, as_actor, pg_temp.id(who), 'Held', 'held', 'held_term'
  from content.posts p where p.text = 'cal open'
  returning comment_id into held;
  answer := pg_temp.as_account(pg_temp.id(restorer), format(
    'select api.act(%L, ''restore'', ''A note'')::text',
    (select jsonb_build_object('case_id', k.case_id) from moderation.cases k
     where k.subject_id = held and k.state = 'open')));
  if answer !~ '^\d+$' then
    return answer;
  end if;
  return (select c.state || ': ' || coalesce(
            (select string_agg(w.name, ',')
             from jsonb_array_elements(e.payload -> 'recipients') r
             join who w on w.account = (r ->> 'account')::uuid), 'nobody')
          from content.comments c, kernel.domain_events e
          where c.comment_id = held and e.event_type = 'comment.created'
            and e.payload ->> 'comment_id' = held::text);
end $$;
select is(pg_temp.told_on_restore('mod', :'page', 'away_mod'), 'published: nobody',
  'restored by another moderator, one written as a page does not tell Cal either');
select is(pg_temp.told_on_restore('mod', pg_temp.actor('mod'), 'away_mod'), 'published: nobody',
  'nor one written as themselves');
select is(pg_temp.told_on_restore('away_mod', :'page', 'admin'), 'published: cal',
  'one by a manager Cal has not blocked does');
select pg_temp.call('away_mod', 'block', 'cal') as done \gset
select is(pg_temp.told_on_restore('away_mod', :'page', 'admin'), 'published: nobody',
  'but not while that manager blocks Cal');
select pg_temp.call('away_mod', 'unblock', 'cal') as done \gset
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (pg_temp.actor('cal'), :'page');
select is(pg_temp.told_on_restore('away_mod', :'page', 'admin'), 'published: nobody',
  'or while Cal blocks the page');
delete from graph.blocks where blocked_actor_id = :'page';

-- A block or mute the staff member made still hides.
select pg_temp.call('mod', 'mute', 'cal') as done \gset
select is(pg_temp.posts('mod') || pg_temp.members('mod', :'pub'), '0', 'a moderator who mutes Cal sees neither posts nor membership');
select pg_temp.call('mod', 'unmute', 'cal') as done \gset
select pg_temp.call('mod', 'block', 'cal') as done \gset
select is(pg_temp.posts('mod') || pg_temp.members('mod', :'pub'), '0', 'the same when the moderator blocks Cal');
select is(pg_temp.profile('mod'), '0 0 kv:not_found', 'and the profile is unavailable');
select pg_temp.call('owner', 'mute', 'cal') as done \gset
select is(pg_temp.posts('owner'), '', 'a mute by an organizer hides the posts in their group');

-- Who counts as staff -------------------------------------------------------------------

select is(pg_temp.posts('former'), 'cal open,cal pub', 'a moderator sees the posts');
delete from identity.roles where account_id = pg_temp.id('former');
select is(pg_temp.posts('former') || pg_temp.members('former', :'pub') || ' ' || pg_temp.profile('former'),
  '0 0 0 kv:not_found', 'and nothing once they are a moderator no more');
select identity.advance(pg_temp.id('suspended'), 'suspend') as done \gset
select is(pg_temp.posts('suspended'), '', 'a suspended moderator sees no posts');
select is(
  pg_temp.as_account(pg_temp.id('suspended'), format(
    'select count(*)::text from api.actor_view where actor_id = %L', pg_temp.actor('cal'))),
  '0', 'and no profile of someone who blocks them');

-- Hidden posts stay hidden, and only the caller's own standing can be asked.
insert into moderation.hidden_subjects (subject_type, subject_id) values ('post', :'open_post');
select is(pg_temp.posts('admin'), 'cal pub', 'a hidden post stays hidden from staff');
select is(
  pg_temp.as_account(pg_temp.id('member'), format(
    'select (graph.sees_past_block(%1$L, %2$L) or groups.sees_past_block(%1$L, %2$L, null))::text',
    pg_temp.id('admin'), pg_temp.actor('cal'))),
  'false', 'a member cannot ask on behalf of an admin');

select * from finish();
rollback;
