-- 0143: the clean-up search collects the ids in use once per run and finds the same
-- photos as the search it replaces.
begin;
select plan(9);

-- The search as 0077 wrote it, to compare with.
create function pg_temp.orphans_0077(n integer) returns table (media_id uuid, bucket text, path text)
language plpgsql stable as $$
declare
  r record;
  refs text := '';
begin
  for r in select * from media.referrer_columns() loop
    refs := refs || format(
      case when r.is_array
        then ' and not exists (select from %I.%I t where m.media_id = any(t.%I))'
        else ' and not exists (select from %I.%I t where t.%I = m.media_id)' end,
      r.table_schema, r.table_name, r.column_name);
  end loop;
  return query execute format(
    'select m.media_id, m.bucket, m.path from media.media m
     where m.created_at < now() - make_interval(hours => 24) %s
     order by m.created_at limit $1', refs) using n;
end $$;

select tests.make_member() as id \gset a_
select actors.actor_of(:'a_id') as actor \gset a_
create temp table member as
select n, tests.make_member() as account_id from generate_series(1, 20) n;

-- 100 old photos of each kind, no two of the same age.
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes, created_at)
select id, :'a_id', p, b, :'a_id' || '/' || id, 10, 10, 100,
       now() - interval '3 days' - n * interval '1 minute' - k * interval '1 second'
from (values (1, 'avatar', 'media'), (2, 'group', 'media'), (3, 'post', 'posts'),
             (4, 'claim', 'claims'), (5, 'feedback', 'feedback')) x (k, p, b)
cross join generate_series(1, 100) n cross join lateral (select md5(p || n)::uuid as id) i;

-- In use: 20 profile photos, 20 group photos, 60 post photos, 30 of claims, 40 screenshots.
insert into actors.member_profiles (actor_id, avatar_media_id)
select actors.actor_of(account_id), md5('avatar' || n)::uuid from member
on conflict (actor_id) do update set avatar_media_id = excluded.avatar_media_id;
insert into groups.groups (name, visibility, join_policy, photo_media_id)
select 'Group ' || n, 'public', 'open', md5('group' || n)::uuid from generate_series(1, 20) n;
insert into content.posts (author_actor_id, account_id, photo_media_ids, content_language, state, deleted_at)
select :'a_actor', :'a_id', array[md5('post' || 2 * n)::uuid, md5('post' || 2 * n - 1)::uuid], 'en',
       case when n > 30 then 'deleted' else 'published' end, case when n > 30 then now() end
from generate_series(1, 40) n;
insert into content.posts (author_actor_id, account_id, text, content_language)
select :'a_actor', :'a_id', 'no photos', 'en' from generate_series(1, 20);
insert into actors.actors (kind) values ('page') returning actor_id as id \gset page_
insert into actors.claims (page_actor_id, account_id, proof_text, proof_media_ids, state, decided_at)
select :'page_id', :'a_id', 'proof', array[md5('claim' || 3 * n)::uuid, md5('claim' || 3 * n - 1)::uuid,
       md5('claim' || 3 * n - 2)::uuid], 'rejected', now()
from generate_series(1, 10) n;
insert into feedback.submissions (idempotency_key, account_id, kind, reference, screenshot_media_ids)
select gen_random_uuid(), :'a_id', 'problem', feedback.new_reference(),
       array[md5('feedback' || 2 * n)::uuid, md5('feedback' || 2 * n - 1)::uuid]
from generate_series(1, 20) n;

select is((select count(*)::integer from media.orphans(500)), 330, 'the 330 photos nothing uses are found');
select results_eq('select * from media.orphans(500)', 'select * from pg_temp.orphans_0077(500)',
  'the same ones, in the same order, as the search it replaces');
select results_eq('select * from media.orphans(7)', 'select * from pg_temp.orphans_0077(7)',
  'a page of them too');
select is((select count(*)::integer from media.orphans(null)), 100, 'no limit means the default');
select is(
  (select jsonb_object_agg(purpose, left_over) from (
     select m.purpose, count(*) as left_over from media.media m
     where not exists (select from media.orphans(500) o where o.media_id = m.media_id)
     group by m.purpose) x),
  '{"avatar": 20, "group": 20, "post": 60, "claim": 30, "feedback": 40}'::jsonb,
  'what is left out is what a profile, group, post, claim or feedback item holds');
update media.media set created_at = now() where media_id = md5('avatar100')::uuid;
select is((select count(*)::integer from media.orphans(500)), 329, 'a new photo has its day');

-- Ten thousand more photos, each in a post. One by one against every post they take many
-- seconds; as a set, a few hundredths of one.
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes, created_at)
select id, :'a_id', 'post', 'posts', :'a_id' || '/' || id, 10, 10, 100, now() - interval '9 days'
from generate_series(1, 10000) n cross join lateral (select md5('many' || n)::uuid as id) i;
insert into content.posts (author_actor_id, account_id, photo_media_ids, content_language)
select :'a_actor', :'a_id', array[md5('many' || n)::uuid], 'en' from generate_series(1, 10000) n;
analyze media.media; analyze content.posts;
set local statement_timeout = '2s';
select is((select count(*)::integer from media.orphans(500)), 329,
  'ten thousand photos in use are passed over in well under two seconds');
set local statement_timeout = 0;

insert into media.referrers values ('content', 'posts', 'no_such_column');
select throws_ok('select * from media.orphans(500)', 'P0001', 'kv:invalid',
  'a registered column that does not exist still stops the search');
select ok(not has_function_privilege('authenticated', 'media.orphans(integer)', 'execute')
  and has_function_privilege('service_role', 'media.orphans(integer)', 'execute'),
  'only the server may run it');

select * from finish();
rollback;
