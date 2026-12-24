-- K48: link previews are cached by URL; only the server stores them.
begin;
select plan(34);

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

create function pg_temp.as_service(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- Signed in as authenticated, but with no account in the token.
create function pg_temp.as_nobody(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  perform set_config('role', 'authenticated', true);
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- What request_link_preview gives a member: (cached, title, image, site), or the error.
create function pg_temp.request(account uuid, link text) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select row(cached, title, image_url, site_name)::text from api.request_link_preview(%L)',
    link))
$$;

create function pg_temp.save(link text, title text, image text, site text) returns text
language sql as $$
  select pg_temp.as_service(format(
    'select row(title, image_url, site_name)::text from api.save_link_preview(%L, %L, %L, %L)',
    link, title, image, site))
$$;

select tests.make_member() as id \gset m_
select tests.make_member() as id \gset n_
select tests.make_account() as id \gset g_

-- Setup ----------------------------------------------------------------------------------
select is(
  (select count(*)::int from kernel.config
   where key in ('moderation.limit_unfurl_new', 'moderation.limit_unfurl_standard',
                 'moderation.limit_unfurl_low')),
  3, 'unfurl has placeholder limits for every tier');
select ok(
  (select relrowsecurity from pg_class where oid = 'content.link_previews'::regclass),
  'RLS is on for link previews');
select ok(not has_table_privilege('authenticated', 'content.link_previews', 'select'),
  'members can not read the preview table directly');
select ok(not has_function_privilege('authenticated',
  'api.save_link_preview(text,text,text,text)', 'execute'), 'members can not store previews');
select ok(not has_function_privilege('anon',
  'api.request_link_preview(text)', 'execute'), 'signed-out callers can not ask for a preview');
select ok(has_function_privilege('authenticated',
  'api.request_link_preview(text)', 'execute'), 'members can ask for a preview');
select is(
  pg_temp.as_nobody($q$select cached::text from api.request_link_preview('https://example.com/a')$q$),
  'kv:unauthenticated', 'a token with no account is refused');
select is(pg_temp.request(:'g_id', 'https://example.com/a'), 'kv:not_active',
  'an account still in the gate can not ask for a preview');

-- A miss ---------------------------------------------------------------------------------
select is(pg_temp.request(:'m_id', 'https://example.com/a'), '(f,,,)',
  'a link never fetched is a miss');
select is(
  pg_temp.as_account(:'m_id', $q$select row(timeout_ms, max_bytes, max_redirects)::text
    from api.request_link_preview('https://example.com/a')$q$),
  '(4000,1048576,3)', 'a miss carries the fetch limits from config');
select is(pg_temp.request(:'m_id', 'ftp://example.com/a'), 'kv:invalid',
  'only http and https links are previewed');
select is(pg_temp.request(:'m_id', 'javascript:alert(1)'), 'kv:invalid',
  'a script link is refused');
select is(pg_temp.request(:'m_id', 'https://example.com/' || repeat('a', 2100)), 'kv:invalid',
  'an overlong link is refused');

-- Storing -------------------------------------------------------------------------------
select is(
  pg_temp.save('https://example.com/a', E'  <b>Gumbo</b>\n\tnight  ', 'https://example.com/g.jpg',
    ' Example  Kitchen '),
  '("Gumbo night",https://example.com/g.jpg,"Example Kitchen")',
  'stored text is plain, trimmed and on one line');
select is(
  pg_temp.save('https://example.com/b', repeat('t', 400), 'javascript:alert(1)', repeat('s', 200)),
  format('(%s,,%s)', repeat('t', 300), repeat('s', 100)),
  'text is capped and a non-web image link is dropped');
select is(pg_temp.save('https://example.com/c', null, 'data:image/png;base64,AAAA', null), '(,,)',
  'a page with nothing to show is cached as empty');
select is(pg_temp.save('https://example.com/h', 'x', 'http://example.com/g.jpg', null), '(x,,)',
  'an image link that is not https is dropped');
select is(pg_temp.save('https://example.com/i', 'x', 'HTTPS://example.com/g.jpg', null), '(x,,)',
  'the https check is exact');
select is(pg_temp.save('notalink', 'x', null, null), 'kv:invalid',
  'the server can not store a preview for a bad link');
select is(
  (select count(*)::int from content.link_previews
   where url_hash = content.url_hash('https://example.com/a')),
  1, 'previews are keyed by a hash of the URL');
select is(pg_temp.save('https://example.com/a', 'Gumbo night, updated', null, null),
  '("Gumbo night, updated",,)', 'storing again replaces the cached preview');
select is(
  (select count(*)::int from content.link_previews
   where url_hash = content.url_hash('https://example.com/a')),
  1, 'replacing keeps one row per URL');

-- A hit ---------------------------------------------------------------------------------
select is(pg_temp.request(:'n_id', 'https://example.com/a'), '(t,"Gumbo night, updated",,)',
  'another member gets the cached preview');
update content.link_previews set fetched_at = now() - interval '8 days'
where url_hash = content.url_hash('https://example.com/a');
select is(pg_temp.request(:'n_id', 'https://example.com/a'), '(f,,,)',
  'a preview older than the cache time is a miss');

-- Gate ----------------------------------------------------------------------------------
update kernel.config set value = '{"count": 3, "period_seconds": 3600}'
where key = 'moderation.limit_unfurl_new';
select is(pg_temp.request(:'m_id', 'https://example.com/d'), '(f,,,)',
  'the third ask this hour still goes through (refused asks are not counted)');
select is(pg_temp.request(:'m_id', 'https://example.com/e'), 'kv:rate_limited',
  'unfurling is rate limited through admit');
insert into moderation.sanctions (account_id, kind, until)
values (:'n_id', 'suspension', now() + interval '1 day');
select is(pg_temp.request(:'n_id', 'https://example.com/f'), 'kv:suspended',
  'a suspended member can not unfurl');

-- On a post ------------------------------------------------------------------------------
select tests.make_member() as id \gset r_
insert into content.posts (author_actor_id, account_id, text, content_language, link_url)
values (actors.actor_of(:'r_id'), :'r_id', 'supper', 'en', 'https://example.com/a')
returning post_id as linked \gset
insert into content.posts (author_actor_id, account_id, text, content_language, link_url)
values (actors.actor_of(:'r_id'), :'r_id', 'new', 'en', 'https://example.com/never')
returning post_id as bare \gset

create function pg_temp.titles(account uuid, post uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select concat_ws(''/'', coalesce((select link_title from api.get_post(%1$L)), ''-''),
       coalesce((select link_title from api.get_timeline(''everyone'') where post_id = %1$L), ''-''))',
    post))
$$;

select is(pg_temp.titles(:'m_id', :'linked'), 'Gumbo night, updated/Gumbo night, updated',
  'a post and the timeline carry the stored title, also past the cache time');
select is(pg_temp.titles(:'m_id', :'bare'), '-/-', 'a link never fetched has none');
insert into moderation.word_filter (term, list) values ('gumbo', 'hold');
select is(pg_temp.titles(:'m_id', :'linked'), '-/-',
  'a title with a word on the hold list is left out');
update moderation.word_filter set list = 'block' where term = 'gumbo';
select is(pg_temp.titles(:'m_id', :'linked'), '-/-', 'and one on the block list');
delete from moderation.word_filter where term = 'gumbo';
select pg_temp.save('https://example.com/a', null, 'https://example.com/g.jpg', null) as done \gset
select is(pg_temp.titles(:'m_id', :'linked'), '-/-', 'a page with no title has none');
select is(content.link_title(null), null, 'nor has a post with no link');
select ok(not has_function_privilege('authenticated', 'content.link_title(text)', 'execute'),
  'members can not look a title up by its link');

select * from finish();
rollback;
