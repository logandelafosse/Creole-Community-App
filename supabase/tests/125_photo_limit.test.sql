-- 0090: photos count against their own daily limit, not the limit of what they are for.
begin;
select plan(13);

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

-- Uploads (when this database has Storage) and registers `n` photos: their ids, or the
-- first refusal.
create function pg_temp.photos(account uuid, purpose text, n integer) returns text
language plpgsql as $$
declare
  ids uuid[] := '{}';
  id uuid;
  f text;
  answer text;
begin
  for i in 1 .. n loop
    id := gen_random_uuid();
    if to_regclass('storage.objects') is not null then
      foreach f in array case when purpose in ('claim', 'feedback') then array['full.jpg']
                              else array['thumb.jpg', 'feed.jpg'] end loop
        execute 'insert into storage.objects (bucket_id, name) values ($1, $2)'
          using case purpose when 'claim' then 'claims' when 'post' then 'posts'
                             when 'feedback' then 'feedback' else 'media' end,
                account || '/' || id || '/' || f;
      end loop;
    end if;
    answer := pg_temp.as_account(account, format(
      'select api.register_media(%L, %L, 1080, 810, 5000)::text', id, purpose));
    if answer is distinct from id::text then
      return answer;
    end if;
    ids := ids || id;
  end loop;
  return ids::text;
end $$;

create function pg_temp.post(account uuid, actor uuid, photos text) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(%L, ''en'', ''Hi'', %L::uuid[], null, null)',
    actor, photos))
$$;

create function pg_temp.claim(account uuid, page uuid, photos text) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select api.submit_claim(%L, ''I run it'', %L::uuid[])::text', page, photos))
$$;

create function pg_temp.used(account uuid, kind text) returns integer
language sql as $$
  select coalesce(sum(count), 0)::integer from moderation.rate_counters c
  where c.account_id = used.account and c.action_kind = kind
$$;

select tests.make_member() as id \gset new_
select tests.make_member() as id \gset low_
insert into moderation.sanctions (account_id, kind) values (:'low_id', 'warning');
select actor_id as id from actors.actors where account_id = :'new_id' and kind = 'member' \gset newa_
select actor_id as id from actors.pages where name = 'Chinbo' \gset page_

-- A new account's whole day of posts, each with as many photos as a post holds.
select is(
  (select array_agg(distinct pg_temp.post(:'new_id', :'newa_id', pg_temp.photos(:'new_id', 'post', 4))
                    ~ '^[0-9a-f-]{36}$')
   from generate_series(1, 10)),
  array[true], 'a new account posts 10 times a day with four photos each');
select is(pg_temp.used(:'new_id', 'post'), 10, 'its photos are not counted as posts');
select is(pg_temp.used(:'new_id', 'photo'), 40, 'they are counted as photos');
select is(pg_temp.post(:'new_id', :'newa_id', '{}'), 'kv:rate_limited', 'an 11th post is refused');

-- Page claims.
select ok(pg_temp.claim(:'new_id', :'page_id', pg_temp.photos(:'new_id', 'claim', 4)) ~ '^[0-9a-f-]{36}$',
  'a new account claims a page with four photos');
select ok(pg_temp.claim(:'low_id', :'page_id', pg_temp.photos(:'low_id', 'claim', 4)) ~ '^[0-9a-f-]{36}$',
  'and so does one with a recent warning');

-- Profile and group photos.
select ok(pg_temp.photos(:'new_id', 'avatar', 1) like '{%' and pg_temp.photos(:'new_id', 'group', 1) like '{%',
  'a profile and a group photo register');
select is(array[pg_temp.used(:'new_id', 'profile'), pg_temp.used(:'new_id', 'group'),
                pg_temp.used(:'new_id', 'photo')],
  array[0, 0, 46], 'and count as photos only');

-- The photo limit holds.
select is(pg_temp.photos(:'new_id', 'post', 15), 'kv:rate_limited', 'past the photo limit a photo is refused');
select is(pg_temp.used(:'new_id', 'photo'), 60, 'at the limit for a new account');
select ok(pg_temp.photos(:'new_id', 'feedback', 1) like '{%', 'a feedback screenshot still registers');
select is(pg_temp.used(:'new_id', 'photo'), 60, 'and is not counted');

-- The limits must fit together: a tier's photos cover its posts and claims with every photo.
select is(
  (select array_agg(t order by t) from unnest(array['low', 'new', 'standard']) t
   where (kernel.config('moderation.limit_photo_' || t) ->> 'count')::integer
         >= (kernel.config('moderation.limit_post_' || t) ->> 'count')::integer
              * kernel.config_int('content.max_photos', 0)
          + (kernel.config('moderation.limit_claim_' || t) ->> 'count')::integer
              * kernel.config_int('actors.claim_max_photos', 0)
     and kernel.config('moderation.limit_photo_' || t) -> 'period_seconds'
         = all (array[kernel.config('moderation.limit_post_' || t) -> 'period_seconds',
                      kernel.config('moderation.limit_claim_' || t) -> 'period_seconds'])),
  array['low', 'new', 'standard'], 'every tier has photos enough for its posts and claims, over the same time');

select * from finish();
rollback;
