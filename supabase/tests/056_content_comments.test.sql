-- K46: comments and reactions.
begin;
select plan(69);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
-- Run `sql` as the migration role with `account` as auth.uid(), the way a
-- definer function called by that member sees it.
create function pg_temp.as_claims(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', account)::text, true);
  perform set_config('request.jwt.claim.sub', coalesce(account::text, ''), true);
  execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;

create function pg_temp.post(account uuid, body text, grp uuid default null) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
       text => %L, "group" => %L)', actors.actor_of(account), body, grp))
$$;

-- Add a comment as the member (or `acting_as`); the new id, or the error.
create function pg_temp.comment(account uuid, post uuid, body text, acting_as uuid default null)
returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select comment_id::text from api.add_comment(post => %L, text => %L, acting_as => %L)',
    post, body, coalesce(acting_as, actors.actor_of(account))))
$$;
create function pg_temp.delc(account uuid, comment uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select ''ok'' from (select api.delete_comment(%L)) x', comment)) $$;
create function pg_temp.react(account uuid, ttype text, target uuid, kind text) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select ''ok'' from (select api.react(%L, %L, %L)) x', ttype, target, kind)) $$;

-- The comment ids a member sees on a post, oldest first, joined by spaces;
-- or the error.
create function pg_temp.seen(account uuid, post uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select coalesce(string_agg(comment_id::text, '' '' order by created_at, comment_id), '''')
     from api.list_comments(%L)', post)) $$;
-- What get_post counts for the member: (comment_count, reaction_counts, my_reaction).
create function pg_temp.counts(account uuid, post uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select row(comment_count, reaction_counts, my_reaction)::text from api.get_post(%L)', post)) $$;
-- How many comments list_comments gives the member.
create function pg_temp.listed(account uuid, post uuid) returns integer language sql as $$
  select pg_temp.as_account(account, format(
    'select count(*)::text from api.list_comments(%L)', post))::integer $$;

-- People: author, member, non-member, someone the author blocks, a muter of
-- the commenter z, a page manager, a moderator.
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset n_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset z_
select tests.make_member() as id \gset u_
select tests.make_account() as id \gset gate_
select actors.actor_of(:'a_id') as id \gset aa_
select actors.actor_of(:'m_id') as id \gset ma_
select actors.actor_of(:'z_id') as id \gset za_
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'aa_id', actors.actor_of(:'b_id'));

insert into groups.groups (name, visibility, join_policy)
values ('Night Owls', 'private', 'approval') returning group_id as id \gset priv_
insert into groups.memberships (group_id, actor_id, role)
values (:'priv_id', :'aa_id', 'owner'), (:'priv_id', :'ma_id', 'member');

select actors.upsert_organization('test', 'p1', 'Page One') as id \gset page_
insert into actors.page_roles (page_actor_id, account_id) values (:'page_id', :'m_id');

select pg_temp.post(:'a_id', 'Hello everyone') as id \gset pub_
select pg_temp.post(:'a_id', 'Hello, owls', :'priv_id') as id \gset privpost_
insert into groups.groups (name, visibility, join_policy)
values ('Early Birds', 'public', 'open') returning group_id as id \gset pubg_
insert into groups.memberships (group_id, actor_id, role) values (:'pubg_id', :'aa_id', 'owner');
select pg_temp.post(:'a_id', 'Hello, birds', :'pubg_id') as id \gset pubgpost_

-- Commenting -----------------------------------------------------------------------
select pg_temp.comment(:'m_id', :'pub_id', 'Nice to see you') as id \gset c1_
select is(
  (select row(post_id, author_actor_id, account_id, text, state)::text
   from content.comments where comment_id = :'c1_id'),
  row(:'pub_id'::uuid, :'ma_id'::uuid, :'m_id'::uuid, 'Nice to see you', 'published')::text,
  'a member comments on a post they can see');
select is(
  (select payload from kernel.domain_events
   where event_type = 'comment.created' and payload ->> 'comment_id' = :'c1_id'),
  jsonb_build_object('comment_id', :'c1_id', 'post_id', :'pub_id', 'author_actor_id', :'ma_id',
    'state', 'published',
    'recipients', jsonb_build_array(jsonb_build_object('account', :'a_id', 'role', 'post_author'))),
  'comment.created carries ids and the post author as recipient, never text');
select pg_temp.comment(:'a_id', :'pub_id', 'Thanks') as id \gset c2_
select is(
  (select payload -> 'recipients' from kernel.domain_events
   where event_type = 'comment.created' and payload ->> 'comment_id' = :'c2_id'),
  '[]'::jsonb, 'the author answering their own post notifies no one');
select pg_temp.comment(:'m_id', :'privpost_id', 'Hoot', :'page_id') as id \gset pagec_
select is(
  (select row(author_actor_id, account_id)::text from content.comments where comment_id = :'pagec_id'),
  row(:'page_id'::uuid, :'m_id'::uuid)::text,
  'a member comments as a page they manage, in a group they belong to');
select ok(pg_temp.comment(:'n_id', :'pubgpost_id', 'hi') ~ '^[0-9a-f-]{36}$',
  'a non-member comments on a public-group post');

-- Refused comments
select is(pg_temp.comment(:'n_id', :'privpost_id', 'hi'), 'kv:not_found',
  'a non-member cannot comment on a private-group post');
select is(pg_temp.comment(:'b_id', :'pub_id', 'hi'), 'kv:not_found',
  'nor someone the author blocked');
select is(pg_temp.comment(:'n_id', :'pub_id', 'hi', :'aa_id'), 'kv:forbidden',
  'nor as another member');
select is(pg_temp.comment(:'n_id', :'pub_id', 'hi', :'page_id'), 'kv:forbidden',
  'nor as a page they don''t manage');
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'aa_id', :'page_id');
select pg_temp.comment(:'m_id', :'pub_id', 'hi', :'page_id') as r \gset blk_
select is(
  array[:'blk_r', (select count(*)::text from kernel.domain_events where event_type = 'comment.created'
                   and payload ->> 'author_actor_id' = :'page_id' and payload ->> 'post_id' = :'pub_id')],
  array['kv:not_found', '0'], 'nor as a page the post''s author blocked, and no one is notified');
delete from graph.blocks where blocked_actor_id = :'page_id';
select is(pg_temp.comment(:'n_id', gen_random_uuid(), 'hi'), 'kv:not_found',
  'a post that doesn''t exist is not found');
select is(
  array[pg_temp.comment(:'n_id', :'pub_id', '   '), pg_temp.comment(:'n_id', :'pub_id', repeat('x', 2001))],
  array['kv:invalid', 'kv:invalid'], 'an empty or over-long comment is refused');
select is(pg_temp.comment(:'gate_id', :'pub_id', 'hi'), 'kv:not_active', 'not eligible: refused');
insert into moderation.word_filter (term, list) values ('zzblock', 'block'), ('zzheld', 'hold');
select is(pg_temp.comment(:'n_id', :'pub_id', 'zzblock words'), 'kv:blocked_term',
  'a blocked term is refused');

insert into moderation.word_filter (term, list) values ('zzheldpost', 'hold');
select pg_temp.post(:'a_id', 'zzheldpost here') as id \gset heldpost_
select is(
  array[pg_temp.comment(:'m_id', :'heldpost_id', 'hi'), pg_temp.react(:'m_id', 'post', :'heldpost_id', 'like')],
  array['kv:not_found', 'kv:not_found'], 'no one comments on or reacts to a held post they can''t see');
select is(
  array[pg_temp.comment(:'a_id', :'heldpost_id', 'hi'), pg_temp.react(:'a_id', 'post', :'heldpost_id', 'like')],
  array['kv:not_found', 'kv:not_found'], 'nor its author, until it is published');
select pg_temp.post(:'a_id', 'To be hidden') as id \gset hidpost_
insert into moderation.hidden_subjects (subject_type, subject_id) values ('post', :'hidpost_id');
select is(
  array[pg_temp.comment(:'m_id', :'hidpost_id', 'hi'), pg_temp.react(:'m_id', 'post', :'hidpost_id', 'like')],
  array['kv:not_found', 'kv:not_found'], 'nor on a hidden post');
select pg_temp.post(:'a_id', 'To be deleted') as id \gset delpost_
select pg_temp.as_account(:'a_id', format('select api.delete_post(%L)::text', :'delpost_id')) as done \gset
select is(
  array[pg_temp.comment(:'a_id', :'delpost_id', 'hi'), pg_temp.react(:'a_id', 'post', :'delpost_id', 'like')],
  array['kv:not_found', 'kv:not_found'], 'nor on a deleted post');

-- Held and hidden comments, blocked and muted authors -------------------------------
select is(pg_temp.as_account(:'m_id', format('select row(state, reason)::text from api.add_comment(
  %L, ''zzheld words'', %L)', :'pub_id', :'ma_id')), '(held,held_term)', 'a held term holds the comment and says why');
select comment_id as id from content.comments where state = 'held' \gset heldc_
select is(
  (select payload -> 'recipients' from kernel.domain_events
   where event_type = 'comment.created' and payload ->> 'comment_id' = :'heldc_id'),
  '[]'::jsonb, 'a held comment notifies no one');
select pg_temp.comment(:'z_id', :'pub_id', 'From z') as id \gset zc_
select pg_temp.comment(:'n_id', :'pub_id', 'From n') as id \gset nc_
select is(pg_temp.seen(:'m_id', :'pub_id'),
  concat_ws(' ', :'c1_id', :'c2_id', :'heldc_id', :'zc_id', :'nc_id'),
  'comments come oldest first, and a held comment shows to its author');
select is(pg_temp.seen(:'n_id', :'pub_id'), concat_ws(' ', :'c1_id', :'c2_id', :'zc_id', :'nc_id'),
  'others don''t see a held comment');
insert into graph.mutes (muter_actor_id, muted_actor_id) values (actors.actor_of(:'u_id'), :'za_id');
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (actors.actor_of(:'n_id'), :'za_id');
select is(
  array[pg_temp.seen(:'u_id', :'pub_id'), pg_temp.seen(:'n_id', :'pub_id'), pg_temp.seen(:'z_id', :'pub_id')],
  array[concat_ws(' ', :'c1_id', :'c2_id', :'nc_id'), concat_ws(' ', :'c1_id', :'c2_id', :'nc_id'),
        concat_ws(' ', :'c1_id', :'c2_id', :'zc_id')],
  'comments hide muted authors and blocks either way');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('comment', :'c2_id');
select is(pg_temp.seen(:'a_id', :'pub_id'), concat_ws(' ', :'c1_id', :'zc_id', :'nc_id'),
  'a hidden comment is gone, for its author too');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'za_id');
select is(pg_temp.seen(:'a_id', :'pub_id'), concat_ws(' ', :'c1_id', :'nc_id'),
  'so is a comment by a hidden author');
delete from moderation.hidden_subjects where subject_type = 'profile';
update actors.actors set status = 'inactive' where actor_id = :'za_id';
select is(pg_temp.seen(:'a_id', :'pub_id'), concat_ws(' ', :'c1_id', :'nc_id'),
  'and by an inactive author');
update actors.actors set status = 'active' where actor_id = :'za_id';
select is(
  array[pg_temp.seen(:'n_id', :'privpost_id'), pg_temp.seen(:'m_id', :'privpost_id')],
  array['kv:not_found', :'pagec_id'], 'comments on a post the member can''t see are not found');
select is(
  pg_temp.as_account(:'m_id', format(
    'select string_agg(comment_id::text, '' '' order by created_at, comment_id)
     from api.list_comments(%L, page_size => 2)', :'pub_id')),
  concat_ws(' ', :'c1_id', :'heldc_id'), 'list_comments pages');
select is(
  pg_temp.as_account(:'m_id', format(
    'select string_agg(comment_id::text, '' '' order by created_at, comment_id)
     from api.list_comments(%L, cursor_at => %L, cursor_id => %L, page_size => 2)',
    :'pub_id', (select created_at from content.comments where comment_id = :'heldc_id'), :'heldc_id')),
  concat_ws(' ', :'zc_id', :'nc_id'), 'and goes on from the last row');
select is(
  array(select pg_temp.as_account(:'m_id', format(
          'select count(*)::text from api.list_comments(%L, %s)', :'pub_id', a))
        from unnest(array['page_size => 0', 'page_size => 101', format('cursor_at => %L', now())]) a),
  array['kv:invalid', 'kv:invalid', 'kv:invalid'], 'list_comments refuses a bad page size or half a cursor');
select is(
  array[pg_temp.as_account(:'n_id', format(
          'select count(*)::text from content.comments where post_id = %L', :'privpost_id')),
        pg_temp.as_account(:'n_id', format(
          'select count(*)::text from content.comments_visible where post_id = %L', :'pub_id'))],
  array['0', '2'], 'the table and the view show a member only the comments list_comments does');
select ok(
  not exists (
    select from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'api' and p.proname in ('list_comments', 'add_comment', 'get_post')
      and 'account_id' = any (p.proargnames)),
  'no api function returns account_id');
select hasnt_column('content', 'comments_visible', 'account_id',
  'comments_visible does not carry the account behind a comment');

-- Deleting ------------------------------------------------------------------------
select is(pg_temp.delc(:'a_id', :'c1_id'), 'kv:not_found',
  'only the account behind a comment deletes it, not the post author');
select is(
  array[pg_temp.delc(:'m_id', :'c1_id'), pg_temp.delc(:'m_id', :'c1_id')], array['ok', 'ok'],
  'the author deletes their comment; again is a no-op');
select is(
  (select count(*)::integer from kernel.domain_events
   where event_type = 'comment.deleted' and payload ->> 'comment_id' = :'c1_id'),
  1, 'comment.deleted is emitted once');
select is(pg_temp.seen(:'m_id', :'pub_id'), concat_ws(' ', :'heldc_id', :'zc_id', :'nc_id'),
  'a deleted comment is gone');
select is(pg_temp.delc(:'n_id', gen_random_uuid()), 'kv:not_found', 'an unknown comment is not found');

-- Reacting ------------------------------------------------------------------------
select is(pg_temp.react(:'m_id', 'post', :'pub_id', 'like'), 'ok', 'a member reacts to a post');
select is(pg_temp.react(:'m_id', 'post', :'pub_id', 'love'), 'ok', 'and reacts again');
select is(
  (select array_agg(kind) from content.reactions where target_id = :'pub_id'), array['love'],
  'reacting twice changes the reaction, never adds a second');
select is(
  (select array_agg(payload ->> 'kind' order by id) from kernel.domain_events
   where event_type = 'reaction.created' and payload ->> 'target_id' = :'pub_id'),
  array['like'], 'reaction.created is emitted when a reaction is set, not when it changes');
select pg_temp.react(:'m_id', 'post', :'pub_id', 'love') as done \gset
select is(
  (select count(*)::integer from kernel.domain_events
   where event_type = 'reaction.created' and payload ->> 'target_id' = :'pub_id'
     and not payload ? 'text'),
  1, 'the same reaction again is a no-op; events carry ids only');
select is(
  array[pg_temp.react(:'n_id', 'post', :'pub_id', 'like'), pg_temp.react(:'z_id', 'post', :'pub_id', 'like')],
  array['ok', 'ok'], 'others react');
select is(
  array[pg_temp.counts(:'m_id', :'pub_id'), pg_temp.counts(:'u_id', :'pub_id'),
        pg_temp.counts(:'n_id', :'pub_id')],
  array['(3,"{""like"": 2, ""love"": 1}",love)', '(1,"{""like"": 1, ""love"": 1}",)',
        '(1,"{""like"": 1, ""love"": 1}",like)'],
  'get_post counts what each member sees: no held, muted or blocked rows');
select is(
  array[pg_temp.listed(:'m_id', :'pub_id'), pg_temp.listed(:'u_id', :'pub_id'), pg_temp.listed(:'n_id', :'pub_id')],
  array[3, 1, 1], 'and the comment count matches list_comments');
select is(pg_temp.react(:'m_id', 'post', :'pub_id', null), 'ok', 'a null kind clears my reaction');
select is(pg_temp.counts(:'m_id', :'pub_id'), '(3,"{""like"": 2}",)', 'and the counts follow');
select is(pg_temp.react(:'m_id', 'post', :'pub_id', null), 'ok', 'clearing twice is a no-op');

select is(pg_temp.react(:'m_id', 'comment', :'nc_id', 'laugh'), 'ok', 'a member reacts to a comment');
select is(
  pg_temp.as_account(:'m_id', format(
    'select row(reaction_counts, my_reaction, mine)::text from api.list_comments(%L)
     where comment_id = %L', :'pub_id', :'nc_id')),
  '("{""laugh"": 1}",laugh,f)', 'list_comments shows each comment''s reactions');
select pg_temp.react(:'u_id', 'comment', :'nc_id', 'laugh') as done \gset
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'ma_id', actors.actor_of(:'u_id'));
select is(
  array(select pg_temp.as_account(v, format('select reaction_counts::text from api.list_comments(%L)
          where comment_id = %L', :'pub_id', :'nc_id')) from unnest(array[:'m_id', :'a_id']::uuid[]) v),
  array['{"laugh": 1}', '{"laugh": 2}'], 'a comment''s counts leave out reactors hidden from the viewer');
delete from graph.blocks where blocker_actor_id = :'ma_id';
select pg_temp.react(:'u_id', 'post', :'pub_id', 'like') as done \gset
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', actors.actor_of(:'u_id'));
update actors.actors set status = 'inactive' where actor_id = :'za_id';
select is(pg_temp.counts(:'a_id', :'pub_id'), '(1,"{""like"": 1}",)',
  'counts leave out inactive reactors and those whose profile is hidden');
delete from moderation.hidden_subjects where subject_type = 'profile';
update actors.actors set status = 'active' where actor_id = :'za_id';
insert into moderation.hidden_subjects (subject_type, subject_id) values ('comment', :'nc_id');
select pg_temp.react(:'m_id', 'comment', :'nc_id', null) as r \gset clr_
select is(
  array[:'clr_r', (select count(*)::text from content.reactions where target_id = :'nc_id' and actor_id = :'ma_id')],
  array['ok', '0'], 'a member clears a reaction on a target they can no longer see');
select is(
  array[pg_temp.react(:'n_id', 'post', :'privpost_id', 'like'),
        pg_temp.react(:'n_id', 'comment', :'pagec_id', 'like'),
        pg_temp.react(:'b_id', 'post', :'pub_id', 'like'),
        pg_temp.react(:'m_id', 'comment', :'c2_id', 'like'),
        pg_temp.react(:'m_id', 'comment', :'c1_id', 'like'),
        pg_temp.react(:'m_id', 'comment', :'heldc_id', 'like')],
  array_fill('kv:not_found'::text, array[6]),
  'no reacting to a post or comment the member can''t see, hidden, deleted or held (even one''s own)');
select is(
  array[pg_temp.react(:'m_id', 'post', :'pub_id', 'shrug'), pg_temp.react(:'m_id', 'group', :'priv_id', 'like'),
        pg_temp.react(:'m_id', null, :'pub_id', 'like')],
  array['kv:invalid', 'kv:invalid', 'kv:invalid'], 'an unknown kind or target type is refused');
select is(pg_temp.react(:'gate_id', 'post', :'pub_id', 'like'), 'kv:not_active', 'not eligible: refused');
select is(
  pg_temp.as_account(:'m_id', format(
    'insert into content.reactions (target_type, target_id, actor_id, kind)
     values (''post'', %L, %L, ''like'') returning 1', :'pub_id', :'ma_id')),
  'permission denied for table reactions', 'members cannot write reactions directly');

update kernel.config set value = '{"count": 0, "period_seconds": 3600}'
where key in ('moderation.limit_reaction_new', 'moderation.limit_reaction_standard',
              'moderation.limit_comment_new', 'moderation.limit_comment_standard');
select is(
  array[pg_temp.react(:'n_id', 'post', :'pub_id', 'love'), pg_temp.comment(:'n_id', :'pub_id', 'more'),
        pg_temp.react(:'n_id', 'post', :'pub_id', null)],
  array['kv:rate_limited', 'kv:rate_limited', 'ok'], 'rate limited: refused, but clearing still works');
update kernel.config set value = '{"count": 500, "period_seconds": 86400}'
where key like 'moderation.limit_reaction_%' or key like 'moderation.limit_comment_%';

-- Suspended -------------------------------------------------------------------------
select tests.make_member() as id \gset t_
select pg_temp.comment(:'t_id', :'pub_id', 'Before') as id \gset tc_
insert into moderation.sanctions (account_id, kind, until)
values (:'t_id', 'suspension', now() + interval '3 days');
select is(
  array[pg_temp.comment(:'t_id', :'pub_id', 'After'), pg_temp.react(:'t_id', 'post', :'pub_id', 'like'),
        pg_temp.delc(:'t_id', :'tc_id')],
  array['kv:suspended', 'kv:suspended', 'ok'],
  'under a suspension a member cannot comment or react, but can delete their own comment');
select identity.advance(:'m_id', 'suspend') as done \gset
select is(
  array[pg_temp.seen(:'m_id', :'pub_id'), pg_temp.delc(:'m_id', :'nc_id')],
  array['kv:not_active', 'kv:not_found'],
  'an account whose access is suspended cannot read comments, or delete one that is not its own');
select identity.advance(:'m_id', 'reinstate') as done \gset

-- The comment subject type --------------------------------------------------------
select is(
  (select row(owner_fn, (select row(s.scope_kind, s.scope_id) from content.comment_scope(:'pagec_id') s))::text
   from moderation.subject_types where type = 'comment'),
  row('content.comment_owner(uuid)', row('group', :'priv_id'::uuid))::text,
  'comments are a subject type, scoped to their post''s group');
select is(
  array(select pg_temp.as_claims(v, format(
          'select case when content.comment_snapshot(%L) is null then ''-'' else ''snap'' end', :'pagec_id'))
        from unnest(array[:'m_id', :'a_id', :'n_id', null]::uuid[]) with ordinality u(v, i) order by i),
  array['snap', 'snap', '-', 'snap'],
  'comment_snapshot follows visibility: nothing for a reporter who can''t see it; the server sees it');
select is(
  array[pg_temp.as_account(:'n_id', format(
          'select ''ok'' from (select api.report(''comment'', %L, ''spam'')) x', :'pagec_id')),
        pg_temp.as_account(:'a_id', format(
          'select ''ok'' from (select api.report(''comment'', %L, ''spam'')) x', :'pagec_id'))],
  array['kv:not_found', 'ok'], 'only a member who can see a comment can report it');

-- An article's post: no extra code ---------------------------------------------------
select content.publish_subject_post(:'page_id', 'article', gen_random_uuid(),
  '{"title": "Headline"}', 'en') as id \gset art_
select pg_temp.comment(:'n_id', :'art_id', 'Good read') as id \gset artc_
select is(
  array[(:'artc_id' ~ '^[0-9a-f-]{36}$')::text, pg_temp.react(:'n_id', 'post', :'art_id', 'like'),
        pg_temp.counts(:'n_id', :'art_id')],
  array['true', 'ok', '(1,"{""like"": 1}",like)'],
  'members comment on and react to an article''s post');
select is(
  (select payload -> 'recipients' from kernel.domain_events
   where event_type = 'comment.created' and payload ->> 'comment_id' = :'artc_id'),
  '[]'::jsonb, 'a page''s subject post has no account to notify');
select is(pg_temp.counts(:'n_id', :'privpost_id'), '(,,)',
  'an unavailable post comes with no counts');

select ok(
  not has_function_privilege('anon', 'api.react(text,uuid,text)', 'execute')
  and not has_function_privilege('anon', 'api.list_comments(uuid,timestamptz,uuid,integer)', 'execute'),
  'visitors cannot call the comment and reaction api');
select is(
  array(select pg_temp.as_claims(null, q) from unnest(array[
    format('select comment_id::text from api.add_comment(%L, ''hi'', %L)', :'pub_id', :'ma_id'),
    format('select api.delete_comment(%L)::text', :'tc_id'),
    format('select api.react(''post'', %L, ''like'')::text', :'pub_id'),
    format('select count(*)::text from api.list_comments(%L)', :'pub_id')]) q),
  array_fill('kv:unauthenticated'::text, array[4]), 'each comment and reaction function needs a member');

select * from finish();
rollback;
