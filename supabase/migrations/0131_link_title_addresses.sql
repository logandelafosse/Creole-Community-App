-- 0131 a link's title is found however its address was written.
--
-- unfurl-link stores a title under the address it opened, which is the link
-- as `new URL()` writes it, without its #part: https://Example.com becomes
-- https://example.com/. A post keeps the link as it was sent, and the title was
-- looked up under that text only. content.link_title now also looks under the
-- link written the same way (content.plain_link), so posts from before this
-- migration get their titles too, and so does a post sent before its title
-- arrived. No post is changed.
--
-- plain_link does the parts of new URL() that plain text needs. An address
-- with other letters than ASCII differs further; the app sends such a post with
-- the address the function gave back. An address with a user part
-- (name@site) is not rewritten.

create function content.plain_link(url text)
returns text
language sql
immutable
set search_path = ''
as $$
  -- m[1] scheme, m[2] site, m[3] port, m[4] the rest.
  select lower(m[1] || m[2])
    || case when lower(m[1]) || m[3] in ('https://:443', 'https://:', 'http://:80', 'http://:') then ''
            else m[3] end
    || case when m[4] ~ '^/' then m[4] else '/' || m[4] end
  from regexp_match(split_part(plain_link.url, '#', 1), '^(https?://)([^/?:@\\]+)(:[0-9]*|)([/?].*|)$', 'i') m
  where m is not null
$$;

create or replace function content.link_title(url text)
returns text
language sql
stable
set search_path = ''
as $$
  select p.title
  from content.link_previews p
  where p.url_hash in (content.url_hash(link_title.url),
                       content.url_hash(content.plain_link(link_title.url)))
    and p.title is not null
    and not exists (select from moderation.filter_match(p.title) f where f.list is not null)
  order by p.url_hash = content.url_hash(link_title.url) desc
  limit 1
$$;

revoke execute on function content.plain_link(text) from public, anon, authenticated;
