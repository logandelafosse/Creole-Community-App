-- Spanish as a content language: a post or an event's post can carry it, a post
-- can be changed to it, and an unknown language is still refused.
begin;
select plan(8);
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
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- A new post's id, or the error.
create function pg_temp.post(account uuid, body text, lang text) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(acting_as => %L, content_language => %L,
       text => %L)', actors.actor_of(account), lang, body))
$$;

-- A new event's announcing post id, or the error.
create function pg_temp.event(account uuid, lang text) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_event(%L)', jsonb_build_object(
      'title', 'Dance ' || lang, 'starts_at', '2030-01-10T18:00:00-06:00',
      'ends_at', '2030-01-10T20:00:00-06:00', 'time_zone', 'America/Chicago',
      'mode', 'online', 'online_url', 'https://example.com/m', 'content_language', lang)))
$$;

-- The language `account` reads on a post.
create function pg_temp.lang(account uuid, post text) returns text
language sql as $$
  select pg_temp.as_account(account,
    format('select content_language from api.get_post(%L)', post))
$$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_

select pg_temp.post(:'a_id', 'Dance on Saturday', 'es') as id \gset es_
select is(pg_temp.lang(:'b_id', :'es_id'), 'es', 'a post in Spanish is read as Spanish');
select is(pg_temp.post(:'a_id', 'Hello', 'xx'), 'kv:invalid', 'an unknown language is refused');

select pg_temp.post(:'a_id', 'Hello everyone', 'en') as id \gset en_
select is(
  pg_temp.as_account(:'a_id', format(
    'select state from api.edit_post(post => %L, content_language => ''es'')', :'en_id')),
  'published', 'a post can be changed to Spanish');
select is(pg_temp.lang(:'b_id', :'en_id'), 'es', 'and is then read as Spanish');
select is(
  (select content_language from content.post_revisions where post_id = :'en_id'), 'en',
  'its revision keeps the old language');
select is(
  pg_temp.as_account(:'a_id', format(
    'select state from api.edit_post(post => %L, content_language => ''xx'')', :'en_id')),
  'kv:invalid', 'an edit to an unknown language is refused');

select is(pg_temp.lang(:'b_id', pg_temp.event(:'a_id', 'es')), 'es',
  'an event is announced in Spanish');
select is(pg_temp.event(:'a_id', 'xx'), 'kv:invalid',
  'an event in an unknown language is refused');

select * from finish();
rollback;
