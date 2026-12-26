-- A posted link gets its page's title however its address was written: a
-- title is stored under the address a browser would open (lower case site,
-- "/" for no path, no default port, no #part), and a post keeps the address as
-- it was sent.
begin;
select plan(22);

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
select tests.make_member() as a_id \gset
select actors.actor_of(:'a_id') as aa \gset

select tests.set_service();
select title from api.save_link_preview('https://example.com/', 'Example home') \gset ignored_
select title from api.save_link_preview('https://example.com/Page?q=A', 'A page') \gset ignored_
select title from api.save_link_preview('https://example.com/?q=1', 'A search') \gset ignored_
select title from api.save_link_preview('http://example.org/', 'Example org') \gset ignored_
select title from api.save_link_preview('https://site-a.example/', 'Site A') \gset ignored_
select title from api.save_link_preview('https://site-a.example/@site-b.example', 'Site A too') \gset ignored_
select tests.reset_role();

select is(content.link_title('https://example.com/'), 'Example home', 'the stored address');
select is(content.link_title('https://example.com'), 'Example home', 'no path');
select is(content.link_title('https://Example.COM'), 'Example home', 'capitals in the site');
select is(content.link_title('https://example.com:443/'), 'Example home', 'the default port');
select is(content.link_title('http://example.org:80'), 'Example org', 'the default port of http');
select is(content.link_title('https://example.com:/'), 'Example home', 'an empty port');
select is(content.link_title('http://example.org:'), 'Example org', 'an empty port of http');
select is(content.link_title('https://example.com#top'), 'Example home', 'a #part and no path');
select is(content.link_title('https://EXAMPLE.com/Page?q=A#dates'), 'A page', 'a #part of a page');
select is(content.link_title('https://example.com?q=1'), 'A search', 'a question and no path');

-- What stays another page.
select is(content.link_title('https://example.com/page?q=A'), null, 'a path keeps its capitals');
select is(content.link_title('https://example.com/Page'), null, 'and its question');
select is(content.link_title('http://example.com/'), null, 'http and https are two addresses');
select is(content.link_title('https://example.com:80/'), null, 'another port is another address');
select is(content.link_title('https://example.com.example.org/'), null, 'and so is another site');
select is(content.link_title(null), null, 'no link has no title');
select is(content.link_title('https://site-a.example:443@site-b.example'), null,
  'an address with a user part is not looked up under the name before it');

-- The address as it was sent comes first.
select tests.set_service();
select title from api.save_link_preview('https://example.com', 'As it was sent') \gset ignored_
select tests.reset_role();
select is(content.link_title('https://example.com'), 'As it was sent',
  'a title stored under the very address wins');
insert into moderation.word_filter (term, list) values ('kvlinkterm', 'block');
select tests.set_service();
select title from api.save_link_preview('https://example.net/', 'A kvlinkterm page') \gset ignored_
select tests.reset_role();
select is(content.link_title('https://example.net'), null, 'a title with a filtered word stays out');

-- Through a post.
select pg_temp.as_account(:'a_id', format(
  'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
     link => ''http://Example.org#map'')', :'aa')) as p \gset
select is(pg_temp.as_account(:'a_id', format(
    'select link_url || '' '' || link_title from api.get_post(%L)', :'p')),
  'http://Example.org#map Example org', 'a post shows the title and keeps its address');
select is(pg_temp.as_account(:'a_id', format(
    'select link_title from api.get_timeline(''actor'', %L) where post_id = %L', :'aa', :'p')),
  'Example org', 'and so does a list of posts');
select ok(not has_function_privilege('authenticated', 'content.plain_link(text)', 'execute'),
  'members can''t call the helper');

select * from finish();
rollback;
