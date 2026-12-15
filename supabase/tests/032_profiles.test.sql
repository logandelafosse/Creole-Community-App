-- K36: a member edits their own profile; the sign-up step can be skipped.
begin;
select plan(18);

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

create function pg_temp.patch(account uuid, patch jsonb) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select ''ok'' from (select api.update_my_profile(%L)) x', patch))
$$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_account() as id \gset gate_
select actors.actor_of(:'a_id') as id \gset a_actor_

select is(
  pg_temp.as_account(:'a_id', 'select row(display_name, setup_done)::text from api.my_profile'),
  '(,f)', 'a new member has an empty profile and the step to do');

-- Skip: an empty patch finishes the step and changes nothing else.
select is(pg_temp.patch(:'b_id', '{}'), 'ok', 'skipping is an empty change');
select is(
  pg_temp.as_account(:'b_id', 'select row(display_name, setup_done)::text from api.my_profile'),
  '(,t)', 'and the step is done');

-- Name only.
select is(pg_temp.patch(:'a_id', '{"display_name": "  Amélie  "}'), 'ok', 'a name alone is enough');
select is(
  pg_temp.as_account(:'a_id', 'select row(display_name, setup_done)::text from api.my_profile'),
  '(Amélie,t)', 'trimmed, and the step is done');
select ok(
  exists (select from kernel.domain_events
          where event_type = 'profile.updated' and payload ->> 'actor_id' = :'a_actor_id'),
  'an event is recorded');

-- Everything else, then clearing.
select is(pg_temp.patch(:'a_id',
  '{"bio": "Fiddler", "place": "Lafayette", "languages": ["lou", "EN", "en"], "kv_level": "learning"}'),
  'ok', 'other fields can be set');
select is(
  pg_temp.as_account(:'a_id',
    'select row(bio, place, array_to_string(languages, '',''), kv_level)::text from api.my_profile'),
  '(Fiddler,Lafayette,"en,lou",learning)', 'stored, with languages deduplicated');
select is(
  pg_temp.as_account(:'b_id', format(
    'select row(name, bio)::text from api.actor_view where actor_id = %L', :'a_actor_id')),
  '(Amélie,Fiddler)', 'other members see the change at once');
select is(pg_temp.patch(:'a_id', '{"bio": null, "languages": null, "kv_level": null}'), 'ok',
  'fields can be cleared');
select is(
  pg_temp.as_account(:'a_id',
    'select row(bio, cardinality(languages), kv_level, display_name)::text from api.my_profile'),
  '(,0,,Amélie)', 'cleared, name kept');

-- Refusals.
select is(pg_temp.patch(:'a_id', '{"display_name": "   "}'), 'kv:invalid', 'the name cannot go blank');
select is(pg_temp.patch(:'a_id', '{"kv_level": "expert"}'), 'kv:invalid', 'unknown level refused');
select is(pg_temp.patch(:'a_id', '{"account_id": "x"}'), 'kv:invalid', 'unknown fields refused');
select is(pg_temp.patch(:'a_id', format('{"bio": "%s"}', repeat('x', 501))::jsonb), 'kv:invalid',
  'a bio over 500 characters refused');
select is(pg_temp.patch(:'gate_id', '{"display_name": "X"}'), 'kv:not_active',
  'an account at the gate cannot edit');

-- Profile photo: only the member's own avatar upload.
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
values
  ('00000000-0000-4000-8000-00000000000a', :'a_id', 'avatar', 'media',
   :'a_id' || '/00000000-0000-4000-8000-00000000000a', 10, 10, 100),
  ('00000000-0000-4000-8000-00000000000b', :'b_id', 'avatar', 'media',
   :'b_id' || '/00000000-0000-4000-8000-00000000000b', 10, 10, 100);
select is(
  pg_temp.patch(:'a_id', '{"avatar_media_id": "00000000-0000-4000-8000-00000000000b"}'),
  'kv:invalid', 'someone else''s photo is refused');
select is(
  pg_temp.patch(:'a_id', '{"avatar_media_id": "00000000-0000-4000-8000-00000000000a"}')
  || pg_temp.as_account(:'a_id', 'select avatar_media_id::text from api.my_profile'),
  'ok00000000-0000-4000-8000-00000000000a', 'their own photo is set');

select * from finish();
rollback;
