-- 0123: a hidden or leaving profile's follow lists, pushes, and its own comments and likes.
begin;
select plan(15);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
create function pg_temp.call(account uuid, fn text, id uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select ''ok'' from (select api.%I(%L)) x', fn, id)) $$;
-- followers|following|counts of `actor`, as `account` reads them.
create function pg_temp.follows(account uuid, actor uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select (select coalesce(string_agg(coalesce(name, ''?''), '','' order by name), ''-'') from api.followers(%1$L))
       || ''|'' || (select coalesce(string_agg(coalesce(name, ''?''), '','' order by name), ''-'') from api.following(%1$L))
       || ''|'' || coalesce((select followers || ''/'' || following from api.follow_counts(%1$L)), ''-'')', actor)) $$;
create function pg_temp.comment(account uuid, post uuid, body text) returns text language sql as $$
  select pg_temp.as_account(account, format('select state from api.add_comment(%L, %L, %L)',
    post, body, actors.actor_of(account))) $$;
-- The comments of a post, its comment count, its likes, and my own like, as `account` reads them.
create function pg_temp.post(account uuid, post uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select (select coalesce(string_agg(text, '','' order by text), ''-'') from api.list_comments(%1$L))
       || ''|'' || p.comment_count || ''|'' || coalesce(p.reaction_counts ->> ''like'', ''0'')
       || ''|'' || coalesce(p.my_reaction, ''-'') from api.get_post(%1$L) p', post)) $$;
create function pg_temp.member(name text) returns uuid language plpgsql as $$
declare id uuid := tests.make_member();
begin
  perform pg_temp.as_account(id, format('select api.update_my_profile(%L) is not null',
    jsonb_build_object('display_name', name)));
  return id;
end $$;

-- h follows v and is followed by v; o looks on.
select pg_temp.member('Hidden') as id \gset h_
select pg_temp.member('Viewer') as id \gset v_
select pg_temp.member('Onlooker') as id \gset o_
select actors.actor_of(:'h_id') as id \gset ha_
select actors.actor_of(:'v_id') as id \gset va_
select pg_temp.call(:'h_id', 'follow', :'va_id') as _, pg_temp.call(:'v_id', 'follow', :'ha_id') as __ \gset
select pg_temp.as_account(:'v_id', format(
  'select post_id::text from api.create_post(%L, ''en'', ''Hello'')', :'va_id')) as id \gset p_
select pg_temp.comment(:'h_id', :'p_id', 'Early'), pg_temp.comment(:'v_id', :'p_id', 'Mine');
select pg_temp.as_account(:'h_id', format('select api.react(''post'', %L, ''like'')::text', :'p_id')) as _ \gset
select is(pg_temp.follows(:'o_id', :'ha_id'), 'Viewer|Viewer|1/1', 'a profile''s follow lists');
select is(pg_temp.post(:'o_id', :'p_id'), 'Early,Mine|2|1|-', 'and comments and likes on a post');

-- Hidden.
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'ha_id');
select is(pg_temp.follows(:'o_id', :'ha_id'), '-|-|-', 'a hidden profile has none for others');
select is(pg_temp.follows(:'v_id', :'ha_id'), '-|-|-', 'nor for someone who follows it');
select is(pg_temp.follows(:'h_id', :'ha_id'), 'Viewer|Viewer|1/1', 'its owner still sees them');
select is(pg_temp.follows(:'o_id', :'va_id'), '?|?|1/1', 'in others'' lists it has no name');
select is(pg_temp.comment(:'h_id', :'p_id', 'Late'), 'published', 'a hidden member comments');
select is(pg_temp.post(:'h_id', :'p_id'), 'Early,Late,Mine|3|1|like',
  'and sees their own comments and like, and the counts that go with them');
select is(array[pg_temp.post(:'v_id', :'p_id'), pg_temp.post(:'o_id', :'p_id')],
  array['Mine|1|0|-', 'Mine|1|0|-'], 'which others do not');
select is(pg_temp.as_account(:'h_id', format('select api.react(''post'', %L, null)::text', :'p_id')), '',
  'the like can be taken back');
select is(pg_temp.post(:'h_id', :'p_id'), 'Early,Late,Mine|3|0|-', 'and is gone');

-- The push about what a hidden member did has no name; another member's has.
insert into notifications.push_tokens (token, account_id, platform)
values ('ExponentPushToken[v]', :'v_id', 'android');
insert into notifications.notifications (recipient_account_id, type, actor_id, subject_type, subject_id)
values (:'v_id', 'new_follower', :'ha_id', 'actor', :'va_id'),
       (:'v_id', 'new_follower', actors.actor_of(:'o_id'), 'actor', :'va_id');
create temp table pushes as select * from notifications.push_claim();
select is((select jsonb_agg(params order by params) from pushes), '[{}, {"name": "Onlooker"}]'::jsonb,
  'a push names who did it, unless their profile is hidden');

-- An account that is still at the gate is asked for the rest of sign-up, hidden or not.
select tests.make_account() as id \gset gate_
select is(
  array(select pg_temp.as_account(:'gate_id', format(q, a)) from unnest(array[:'ha_id', :'va_id']) a, unnest(array[
    'select count(*)::text from api.followers(%L)', 'select count(*)::text from api.following(%L)',
    'select count(*)::text from api.follow_counts(%L)']) q),
  array_fill('kv:not_active'::text, array[6]), 'an account at the gate reads no follow lists, hidden or not');

-- Leaving, and back.
delete from moderation.hidden_subjects where subject_id = :'ha_id';
select is(pg_temp.follows(:'o_id', :'ha_id'), 'Viewer|Viewer|1/1', 'shown again');
select pg_temp.as_account(:'h_id', 'select api.request_deletion()::text') as _ \gset
select is(pg_temp.follows(:'o_id', :'ha_id'), '-|-|-', 'someone who is leaving has no follow lists');

select * from finish();
rollback;
