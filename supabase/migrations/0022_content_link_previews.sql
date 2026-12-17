-- 0022 link previews (K48): the title, image and site name fetched for a link.
--
-- unfurl-link (an Edge Function) calls api.request_link_preview with the
-- member's token (admit, then a fresh cached preview or a miss with the fetch
-- limits), fetches the page on a miss, and stores it with api.save_link_preview
-- (server only). Previews are keyed by a hash of the URL; a reader reaches one
-- through a post's link_url, so through content.posts_visible. Page text is
-- untrusted: only capped plain strings and https image links are kept.

-- Placeholders until Logan sets them (K40), like the limits in 0015.
insert into kernel.config (key, value) values
  ('moderation.limit_unfurl_new', '{"count": 60, "period_seconds": 3600}'),
  ('moderation.limit_unfurl_standard', '{"count": 200, "period_seconds": 3600}'),
  ('moderation.limit_unfurl_low', '{"count": 20, "period_seconds": 3600}'),
  ('content.link_preview_ttl_hours', '168'),
  ('content.unfurl_timeout_ms', '4000'),
  ('content.unfurl_max_bytes', '1048576'),
  ('content.unfurl_max_redirects', '3')
on conflict (key) do nothing;

create table content.link_previews (
  url_hash text primary key check (url_hash ~ '^[0-9a-f]{64}$'),
  title text check (length(title) <= 300),
  image_url text check (image_url ~ '^https://\S+$' and length(image_url) <= 2048),
  site_name text check (length(site_name) <= 100),
  fetched_at timestamptz not null default now()
);
alter table content.link_previews enable row level security;
-- No policies: only definer functions and the server read or write it.
revoke all on content.link_previews from public, anon, authenticated;
grant select, insert, update, delete on content.link_previews to service_role;

-- Helpers ---------------------------------------------------------------------------

-- The same check posts use for link_url.
create function content.is_link(url text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(is_link.url ~ '^https?://\S+$' and length(is_link.url) <= 2048, false)
$$;

create function content.url_hash(url text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(url_hash.url, 'UTF8')), 'hex')
$$;

-- Untrusted page text as one short plain line: tags and control characters
-- removed, spaces collapsed, trimmed, cut to `cap`. Empty becomes null.
create function content.plain_text(raw text, cap integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(left(btrim(regexp_replace(
    regexp_replace(plain_text.raw, '<[^>]*>', ' ', 'g'),
    '[[:space:][:cntrl:]]+', ' ', 'g')), plain_text.cap)), '')
$$;

-- Writes ----------------------------------------------------------------------------

-- What the unfurl-link function needs before it fetches anything: admit('unfurl')
-- for the caller, the cached preview if it is fresh, and the fetch limits.
-- `account` must be the caller: admit counts against auth.uid().
create function content.request_link_preview(account uuid, url text)
returns table (
  cached boolean, title text, image_url text, site_name text, fetched_at timestamptz,
  timeout_ms integer, max_bytes integer, max_redirects integer
)
language plpgsql
set search_path = ''
as $$
declare
  hit content.link_previews;
begin
  perform identity.require_participant(request_link_preview.account);
  perform moderation.require(moderation.admit('unfurl'));
  if request_link_preview.account is distinct from auth.uid() then
    raise exception 'kv:forbidden';
  end if;
  if not content.is_link(request_link_preview.url) then
    raise exception 'kv:invalid';
  end if;

  select p.* into hit
  from content.link_previews p
  where p.url_hash = content.url_hash(request_link_preview.url)
    and p.fetched_at > now() - make_interval(
      hours => kernel.config_int('content.link_preview_ttl_hours', 168));

  return query select hit.url_hash is not null, hit.title, hit.image_url, hit.site_name,
    hit.fetched_at, kernel.config_int('content.unfurl_timeout_ms', 4000),
    kernel.config_int('content.unfurl_max_bytes', 1048576),
    kernel.config_int('content.unfurl_max_redirects', 3);
end
$$;

-- Store what a page said about itself, replacing an older preview of the same
-- link. Server only. A page with nothing usable is stored empty, so it isn't
-- fetched again until the cache time passes.
create function content.save_link_preview(
  url text, page_title text, page_image_url text, page_site_name text
)
returns table (title text, image_url text, site_name text, fetched_at timestamptz)
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  image text := btrim(save_link_preview.page_image_url);
begin
  if not content.is_link(save_link_preview.url) then
    raise exception 'kv:invalid';
  end if;
  if not content.is_link(image) or image !~ '^https://' or image ~ '[<>"''\\]' then
    image := null;
  end if;

  return query
  insert into content.link_previews as p (url_hash, title, image_url, site_name, fetched_at)
  values (content.url_hash(save_link_preview.url),
          content.plain_text(save_link_preview.page_title, 300), image,
          content.plain_text(save_link_preview.page_site_name, 100), now())
  on conflict (url_hash) do update
    set title = excluded.title, image_url = excluded.image_url,
        site_name = excluded.site_name, fetched_at = excluded.fetched_at
  returning p.title, p.image_url, p.site_name, p.fetched_at;
end
$$;

revoke execute on function
  content.is_link(text), content.url_hash(text), content.plain_text(text, integer),
  content.request_link_preview(uuid, text), content.save_link_preview(text, text, text, text)
from public, anon, authenticated;
grant execute on function
  content.is_link(text), content.url_hash(text), content.plain_text(text, integer),
  content.request_link_preview(uuid, text), content.save_link_preview(text, text, text, text)
to service_role;

-- api ---------------------------------------------------------------------------------

create function api.request_link_preview(url text)
returns table (
  cached boolean, title text, image_url text, site_name text, fetched_at timestamptz,
  timeout_ms integer, max_bytes integer, max_redirects integer
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from content.request_link_preview(auth.uid(), request_link_preview.url);
end
$$;

create function api.save_link_preview(
  url text, page_title text default null, page_image_url text default null,
  page_site_name text default null
)
returns table (title text, image_url text, site_name text, fetched_at timestamptz)
language sql
security definer
set search_path = ''
as $$
  select * from content.save_link_preview(
    save_link_preview.url, save_link_preview.page_title, save_link_preview.page_image_url,
    save_link_preview.page_site_name)
$$;

revoke execute on function
  api.request_link_preview(text), api.save_link_preview(text, text, text, text)
from public, anon, authenticated;
grant execute on function api.request_link_preview(text) to authenticated, service_role;
grant execute on function api.save_link_preview(text, text, text, text) to service_role;
