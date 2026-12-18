-- K54: get_post and list_comments carry their author's card, with a hidden
-- profile's name and picture left out and author_hidden set (as on timelines),
-- except for the account behind it or a manager of the page; a member with no
-- name is not hidden. actor_view leaves out a hidden profile for everyone but
-- the account behind it.
begin;
select plan(21);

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

create function pg_temp.post(account uuid, body text, acting_as uuid default null) returns uuid
language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
       text => %L)', coalesce(acting_as, actors.actor_of(account)), body))::uuid
$$;

create function pg_temp.comment(account uuid, post uuid, body text, acting_as uuid default null)
returns uuid language sql as $$
  select pg_temp.as_account(account, format(
    'select comment_id::text from api.add_comment(post => %L, text => %L, acting_as => %L)',
    post, body, coalesce(acting_as, actors.actor_of(account))))::uuid
$$;

-- The post's author as get_post gives it: (kind, name, has a picture, hidden).
create function pg_temp.post_author(account uuid, post uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select row(author_kind, author_name, author_avatar_media_id is not null, author_hidden)::text
     from api.get_post(%L)', post))
$$;

-- Each comment's text and author as list_comments gives them, in order.
create function pg_temp.comment_authors(account uuid, post uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select string_agg(row(text, author_kind, author_name, author_avatar_media_id is not null,
         author_hidden)::text, '';'' order by ord)
     from api.list_comments(%L) with ordinality c(comment_id, author_actor_id, author_kind,
       author_name, author_avatar_media_id, author_hidden, text, state, created_at, mine,
       reaction_counts, my_reaction, ord)', post))
$$;

-- Whether actor_view shows the actor to the account.
create function pg_temp.sees(account uuid, actor uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select count(*)::text from api.actor_view where actor_id = %L', actor))
$$;

-- Whether actor_view shows the actor to a caller with no account (the server).
create function pg_temp.server_sees(actor uuid) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  select count(*)::text into result from api.actor_view where actor_id = server_sees.actor;
  perform tests.reset_role();
  return result;
end $$;

-- Ada (with a picture), a viewer, and a page Ada manages.
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset v_
select actors.actor_of(:'a_id') as id \gset aa_
update actors.member_profiles set display_name = 'Ada' where actor_id = :'aa_id';
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
select m, :'a_id', 'avatar', 'media', :'a_id' || '/' || m, 1, 1, 1 from gen_random_uuid() m
returning media_id as id \gset avatar_
update actors.member_profiles set avatar_media_id = :'avatar_id' where actor_id = :'aa_id';
select actors.upsert_organization('test', 'p1', 'Page One') as id \gset page_
insert into actors.page_roles (page_actor_id, account_id) values (:'page_id', :'a_id');

select pg_temp.post(:'a_id', 'Hello') as id \gset post_
select pg_temp.post(:'a_id', 'From the page', :'page_id') as id \gset pagepost_
select pg_temp.comment(:'a_id', :'post_id', 'First') as id \gset c1_
select pg_temp.comment(:'a_id', :'post_id', 'Second', :'page_id') as id \gset c2_
select pg_temp.comment(:'v_id', :'post_id', 'Third') as id \gset c3_

-- Authors on the post screen -------------------------------------------------------------
select is(pg_temp.post_author(:'v_id', :'post_id'), '(member,Ada,t,f)',
  'get_post carries its author''s kind, name and picture, not hidden');
select is(pg_temp.post_author(:'v_id', :'pagepost_id'), '(page,"Page One",f,f)',
  'and a page''s name');
select is(pg_temp.comment_authors(:'v_id', :'post_id'),
  '(First,member,Ada,t,f);(Second,page,"Page One",f,f);(Third,member,,f,f)',
  'list_comments carries each comment''s author, oldest first');
select pg_temp.post(:'v_id', 'Unnamed') as id \gset vpost_
select is(pg_temp.post_author(:'a_id', :'vpost_id'), '(member,,f,f)',
  'a member who set no name has no name and is not hidden');

insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'aa_id');
select is(pg_temp.post_author(:'v_id', :'post_id'), '(member,,f,t)',
  'a hidden profile''s name and picture stay out of get_post and it reads as hidden');
select is(pg_temp.post_author(:'a_id', :'post_id'), '(member,Ada,t,f)',
  'but not for its own account, as actor_view shows it');
select is(pg_temp.comment_authors(:'v_id', :'post_id'),
  '(Second,page,"Page One",f,f);(Third,member,,f,f)',
  'a hidden profile''s comments stay out of list_comments');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'page_id');
select is(pg_temp.post_author(:'v_id', :'pagepost_id'), '(page,,f,t)',
  'and a hidden page''s name stays out of get_post');
select is(pg_temp.post_author(:'a_id', :'pagepost_id'), '(page,"Page One",f,f)',
  'but not for a manager of the page');
select is(pg_temp.comment_authors(:'v_id', :'post_id'), '(Third,member,,f,f)',
  'list_comments leaves out the hidden page''s comment too');

-- Profiles -------------------------------------------------------------------------------
select is(pg_temp.sees(:'v_id', :'aa_id'), '0', 'actor_view leaves out a hidden member profile');
select is(pg_temp.sees(:'v_id', :'page_id'), '0', 'and a hidden page');
select is(pg_temp.sees(:'a_id', :'aa_id'), '1', 'but shows a hidden profile to its own account');
select is(pg_temp.sees(:'a_id', :'page_id'), '1', 'and a hidden page to its manager');
select is(pg_temp.server_sees(:'page_id'), '0',
  'a caller with no account is not a manager: a hidden page stays out');
select is(pg_temp.server_sees(:'aa_id'), '0', 'and so does a hidden member profile');
delete from moderation.hidden_subjects where subject_type = 'profile';
select is(pg_temp.sees(:'v_id', :'aa_id'), '1', 'a profile shows again once no longer hidden');
select is(pg_temp.post_author(:'v_id', :'post_id'), '(member,Ada,t,f)',
  'and so do its name and picture');

-- A post that is gone has no author ------------------------------------------------------
select is(pg_temp.as_account(:'v_id', format(
    'select row(unavailable, author_kind, author_name)::text from api.get_post(%L)',
    gen_random_uuid())), '(gone,,)', 'a missing post carries no author');

-- Grants stay as they were ----------------------------------------------------------------
select ok(
  not has_function_privilege('anon', 'api.get_post(uuid)', 'execute')
  and not has_function_privilege('anon', 'api.list_comments(uuid,timestamptz,uuid,integer)', 'execute')
  and has_function_privilege('authenticated', 'api.get_post(uuid)', 'execute')
  and has_function_privilege('authenticated', 'api.list_comments(uuid,timestamptz,uuid,integer)',
                             'execute'),
  'members, not visitors, may call get_post and list_comments');
select is(
  (select count(*)::integer from kernel.write_rpcs
   where object in ('api.get_post(uuid)', 'api.list_comments(uuid,timestamptz,uuid,integer)')),
  0, 'reads are not write RPCs');

select * from finish();
rollback;
