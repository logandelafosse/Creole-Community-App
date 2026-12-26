-- FB5: screenshots for Help and feedback (0081). They live in the private
-- `feedback` bucket as <account>/<media id>/full.jpg, are registered with the
-- media purpose `feedback`, are read by their owner only (no moderator or admin
-- read through the app), and stay while a feedback item holds them.
begin;
select plan(43);

create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  if account is null then perform tests.set_anon(); else perform tests.set_member(account); end if;
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

create function pg_temp.put(bucket text, name text, age interval default interval '0') returns void
language sql as $$
  insert into storage.objects (bucket_id, name, created_at) values (bucket, name, now() - age)
$$;

-- How many objects in the feedback bucket under owner's folder the account can read.
create function pg_temp.reads(account uuid, owner uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select count(*)::text from storage.objects where bucket_id = ''feedback'' and name like %L',
    owner::text || '/%'))
$$;

-- A registered screenshot of the account, made `age` ago, without going through Storage.
create function pg_temp.shot(owner uuid, age interval default interval '0') returns uuid
language sql as $$
  insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes,
                           created_at)
  select m, owner, 'feedback', 'feedback', owner::text || '/' || m::text, 10, 10, 100, now() - age
  from (select gen_random_uuid() as m) x
  returning media_id
$$;

-- Runs api.admit_feedback as the server; the result, or {"error": message}.
create function pg_temp.admit(account uuid, shots uuid[]) returns jsonb
language plpgsql as $$
declare
  r jsonb;
begin
  perform tests.set_service();
  r := api.admit_feedback(gen_random_uuid(), account, null, null, 'problem', null, false, false,
                          null, shots);
  perform tests.reset_role();
  return r;
exception when others then
  perform tests.reset_role();
  return jsonb_build_object('error', sqlerrm);
end $$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset mod_
select tests.make_member() as id \gset adm_
select tests.make_member() as id \gset sus_
insert into identity.roles (account_id, role) values (:'mod_id', 'moderator'), (:'adm_id', 'admin');

-- The bucket -------------------------------------------------------------------------------

select is(
  (select public::text || ':' || file_size_limit::text || ':' || array_to_string(allowed_mime_types, ',')
   from storage.buckets where id = 'feedback'),
  'false:10485760:image/jpeg', 'the feedback bucket is private, 10 MiB, JPEG only');

-- Uploading --------------------------------------------------------------------------------

select gen_random_uuid() as id \gset up_
select is(pg_temp.as_account(:'a_id', format(
  'insert into storage.objects (bucket_id, name) values (''feedback'', %L) returning split_part(name, ''/'', 3)',
  :'a_id' || '/' || :'up_id' || '/full.jpg')),
  'full.jpg', 'a member uploads a screenshot into their own folder');
select matches(pg_temp.as_account(:'b_id', format(
  'insert into storage.objects (bucket_id, name) values (''feedback'', %L) returning name',
  :'a_id' || '/' || gen_random_uuid() || '/full.jpg')),
  'row-level security', 'nobody uploads into another member''s folder');
select matches(pg_temp.as_account(null, format(
  'insert into storage.objects (bucket_id, name) values (''feedback'', %L) returning name',
  :'a_id' || '/' || gen_random_uuid() || '/full.jpg')),
  'row-level security|permission denied', 'a visitor uploads nothing');
select identity.advance(:'sus_id', 'suspend') \gset _
select matches(pg_temp.as_account(:'sus_id', format(
  'insert into storage.objects (bucket_id, name) values (''feedback'', %L) returning name',
  :'sus_id' || '/' || gen_random_uuid() || '/full.jpg')),
  'row-level security', 'a suspended member cannot upload a screenshot');

-- Reading ----------------------------------------------------------------------------------

select is(pg_temp.reads(:'a_id', :'a_id'), '1', 'the owner reads their own screenshot');
select is(pg_temp.reads(:'b_id', :'a_id'), '0', 'another member does not');
select is(pg_temp.reads(:'mod_id', :'a_id'), '0', 'nor does a moderator');
select is(pg_temp.reads(:'adm_id', :'a_id'), '0', 'nor does an admin');
select is(pg_temp.reads(null, :'a_id'), '0', 'nor does a visitor');
select gen_random_uuid() as id \gset susup_
select pg_temp.put('feedback', :'sus_id' || '/' || :'susup_id' || '/full.jpg');
select is(pg_temp.reads(:'sus_id', :'sus_id'), '0',
  'a member who cannot take part reads nothing there, not even their own folder');
select is(
  (select count(*)::integer from pg_policies
   where schemaname = 'storage' and tablename = 'objects' and policyname = 'kv_feedback_select'
     and cmd = 'SELECT' and roles = '{authenticated}'),
  1, 'the read policy is for signed-in members only');

-- Registering ------------------------------------------------------------------------------

select is(
  pg_temp.as_account(:'a_id', format(
    'select api.register_media(%L, ''feedback'', 1170, 2532, 90000)::text', :'up_id')),
  :'up_id', 'a screenshot registers with only full.jpg uploaded');
select is(
  (select purpose || ':' || bucket || ':' || path from media.media where media_id = :'up_id'),
  'feedback:feedback:' || :'a_id' || '/' || :'up_id', 'and is recorded in the feedback bucket');
select gen_random_uuid() as id \gset missing_
select is(
  pg_temp.as_account(:'a_id', format(
    'select api.register_media(%L, ''feedback'', 1170, 2532, 90000)::text', :'missing_id')),
  'kv:not_found', 'a screenshot whose file was never uploaded is refused');
select gen_random_uuid() as id \gset wrong_
select pg_temp.put('posts', :'a_id' || '/' || :'wrong_id' || '/full.jpg');
select is(
  pg_temp.as_account(:'a_id', format(
    'select api.register_media(%L, ''feedback'', 1170, 2532, 90000)::text', :'wrong_id')),
  'kv:not_found', 'a file in another bucket does not register as a screenshot');
select is(
  pg_temp.as_account(:'sus_id', format(
    'select api.register_media(%L, ''feedback'', 1170, 2532, 90000)::text', :'susup_id')),
  'kv:not_active', 'a suspended member cannot register a screenshot');
-- As the owner role with the member's claims: moderation.admit is not granted to members.
select set_config('request.jwt.claims',
         json_build_object('sub', :'a_id', 'role', 'authenticated')::text, true),
       set_config('request.jwt.claim.sub', :'a_id', true) \gset _
select is((moderation.admit('feedback')).decision, 'allow', 'moderation.admit knows the feedback kind');
select tests.reset_role() \gset _
select is(
  (select count(*)::integer from moderation.rate_counters
   where account_id = :'a_id' and action_kind = 'feedback'),
  0, 'and counts it against no limit');
select is(
  pg_temp.as_account(:'a_id', format(
    'select api.register_media(%L, ''claim'', 800, 600, 90000)::text', :'up_id')),
  'kv:not_found', 'claim proof is still looked for in claims');

-- The bucket goes with the purpose ---------------------------------------------------------

select gen_random_uuid() as id \gset bad_
select throws_ok(
  format('insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
          values (%L, %L, ''feedback'', ''media'', %L, 1, 1, 1)',
         :'bad_id', :'a_id', :'a_id' || '/' || :'bad_id'),
  '23514',
  'new row for relation "media" violates check constraint "media_purpose_bucket_check"',
  'a screenshot cannot be recorded in the public bucket');
select throws_ok(
  format('insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
          values (%L, %L, ''post'', ''feedback'', %L, 1, 1, 1)',
         :'bad_id', :'a_id', :'a_id' || '/' || :'bad_id'),
  '23514',
  'new row for relation "media" violates check constraint "media_purpose_bucket_check"',
  'and nothing but a screenshot is recorded in the feedback bucket');
select throws_ok(
  format('insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
          values (%L, %L, ''screenshot'', ''feedback'', %L, 1, 1, 1)',
         :'bad_id', :'a_id', :'a_id' || '/' || :'bad_id'),
  '23514', null, 'an unknown purpose is still refused');

-- The media row ----------------------------------------------------------------------------

select is(pg_temp.as_account(:'a_id', format(
  'select count(*)::text from api.media_view where media_id = %L', :'up_id')),
  '1', 'the owner sees their screenshot''s details');
select is(pg_temp.as_account(:'b_id', format(
  'select count(*)::text from api.media_view where media_id = %L', :'up_id')),
  '0', 'another member does not');
select is(pg_temp.as_account(:'mod_id', format(
  'select count(*)::text from api.media_view where media_id = %L', :'up_id')),
  '0', 'nor does a moderator');
select is(pg_temp.as_account(:'adm_id', format(
  'select count(*)::text from api.media_view where media_id = %L', :'up_id')),
  '0', 'nor does an admin');
select is(pg_temp.as_account(:'b_id', format(
  'select count(*)::text from media.media where media_id = %L', :'up_id')),
  '0', 'nor through the table');
select pg_temp.shot(:'b_id') as id \gset bshot_
select gen_random_uuid() as id \gset claim_
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
values (:'claim_id', :'b_id', 'claim', 'claims', :'b_id' || '/' || :'claim_id', 10, 10, 100);
select is(pg_temp.as_account(:'mod_id', format(
  'select count(*)::text from api.media_view where media_id = %L', :'claim_id')),
  '1', 'a moderator still sees claim proof');
select is(pg_temp.as_account(:'a_id', format(
  'select count(*)::text from api.media_view where media_id in (%L, %L)', :'claim_id', :'bshot_id')),
  '0', 'and a member still sees neither another''s claim proof nor screenshot');

-- admit_feedback takes only the account's own screenshots ----------------------------------

select ok(pg_temp.admit(:'a_id', array[:'up_id']::uuid[]) ? 'reference',
  'a member sends their own screenshot');
select pg_temp.shot(:'a_id') as id \gset ashot_
select gen_random_uuid() as id \gset apost_
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
values (:'apost_id', :'a_id', 'post', 'posts', :'a_id' || '/' || :'apost_id', 10, 10, 100);
select is(pg_temp.admit(:'a_id', array[:'ashot_id', :'apost_id']::uuid[]) ->> 'error', 'kv:not_found',
  'a media row that is not a screenshot is kv:not_found');
select is(pg_temp.admit(:'a_id', array[:'bshot_id']::uuid[]) ->> 'error', 'kv:not_found',
  'someone else''s screenshot is kv:not_found');
select is(
  (select count(*)::integer from feedback.submissions where account_id = :'a_id'), 1,
  'and neither refused item is stored');

-- Cleanup: attached screenshots stay, unattached ones go -----------------------------------

select is(
  (select count(*)::integer from media.referrers
   where table_schema = 'feedback' and table_name = 'submissions' and column_name = 'screenshot_media_ids'),
  1, 'feedback.submissions.screenshot_media_ids is a media referrer');
select ok(
  exists (select from media.referrer_columns() r
          where r.table_schema = 'feedback' and r.table_name = 'submissions' and r.is_array),
  'and resolves as a uuid[] column');
select pg_temp.shot(:'a_id', interval '3 days') as id \gset old_attached_
select pg_temp.shot(:'a_id', interval '3 days') as id \gset old_loose_
select pg_temp.shot(:'a_id', interval '1 hour') as id \gset young_loose_
insert into feedback.submissions (idempotency_key, account_id, kind, reference, screenshot_media_ids)
values (gen_random_uuid(), :'a_id', 'problem', 'ZZZ-ZZ2', array[:'old_attached_id']::uuid[]);
select ok(not exists (select from media.orphans(500) o where o.media_id = :'old_attached_id'),
  'a screenshot a feedback item holds is not an orphan');
select ok(exists (select from media.orphans(500) o where o.media_id = :'old_loose_id'),
  'one never sent is an orphan after the grace period');
select ok(not exists (select from media.orphans(500) o where o.media_id = :'young_loose_id'),
  'but not before');
set local role service_role;
select is(
  (select string_agg(o.bucket, ',') from api.media_orphans(500) o
   where o.media_id in (:'old_attached_id', :'old_loose_id')),
  'feedback', 'the server''s list keeps the attached one and gives the bucket of the other');
reset role;
select gen_random_uuid() as id \gset stray_
select pg_temp.put('feedback', :'a_id' || '/' || :'stray_id' || '/full.jpg', interval '3 days');
select pg_temp.put('feedback', 'stray.jpg', interval '3 days');
select is(
  (select array_agg(u.bucket || ':' || u.name order by u.name collate "C")
   from media.unregistered_uploads(500) u where u.bucket = 'feedback'),
  array['feedback:' || :'a_id' || '/' || :'stray_id' || '/full.jpg', 'feedback:stray.jpg'],
  'an old screenshot that was never registered is listed for removal, whatever its name');
select is(media.unrecognised_uploads(), 1, 'an object of another shape there is counted');
update feedback.submissions set screenshot_media_ids = '{}' where reference = 'ZZZ-ZZ2';
select ok(exists (select from media.orphans(500) o where o.media_id = :'old_attached_id'),
  'once the item lets go of it (the prune job), the screenshot is an orphan');

select * from finish();
rollback;
