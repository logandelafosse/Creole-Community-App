-- K41: reports, cases and evidence, and the profile subject type.
begin;
select plan(20);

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

create function pg_temp.report(account uuid, type text, subject uuid, reason text, note text default null)
returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select ''ok'' from (select api.report(%L, %L, %L, %L)) x', type, subject, reason, note))
$$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset t_
select tests.make_account() as id \gset gate_
select actors.actor_of(:'t_id') as id \gset ta_
select actors.actor_of(:'a_id') as id \gset aa_
update actors.member_profiles set display_name = 'Target', bio = 'first bio'
where actor_id = :'ta_id';

-- Registration ---------------------------------------------------------------

select is(
  (select owner_fn::text from moderation.subject_types where type = 'profile'),
  'actors.profile_owner(uuid)', 'profiles are a registered subject type');
select is(actors.profile_owner(:'ta_id'), :'t_id'::uuid, 'a profile''s owner is its account');
select is(actors.profile_snapshot(:'ta_id') ->> 'display_name', 'Target', 'the snapshot has the name');
select is(actors.profile_snapshot(gen_random_uuid()), null, 'no snapshot for a missing actor');

-- Reporting ------------------------------------------------------------------

select is(pg_temp.report(:'a_id', 'profile', :'ta_id', 'harassment', '  rude to me  '), 'ok',
  'a member reports a profile');
select is((select count(*)::integer from moderation.cases where subject_id = :'ta_id'), 1,
  'a case is opened');
select is(
  (select scope_kind from moderation.cases where subject_id = :'ta_id'), 'global',
  'in the scope the subject type gives');
select is((select note from moderation.reports where reporter_account_id = :'a_id'), 'rude to me',
  'the note is trimmed');

update actors.member_profiles set bio = 'edited bio' where actor_id = :'ta_id';
select is(pg_temp.report(:'b_id', 'profile', :'ta_id', 'spam'), 'ok', 'a second member reports it');
select is((select count(*)::integer from moderation.cases where subject_id = :'ta_id'), 1,
  'two reports make one case');
select is(
  (select count(*)::integer from moderation.reports r join moderation.cases c using (case_id)
   where c.subject_id = :'ta_id'), 2, 'with two reports');
select is(
  (select snapshot ->> 'bio' from moderation.evidence e join moderation.cases c using (case_id)
   where c.subject_id = :'ta_id'), 'first bio',
  'evidence is the subject as it stood at the first report');

select is(pg_temp.report(:'a_id', 'profile', :'ta_id', 'spam'), 'ok',
  'reporting again is accepted');
select is(
  (select count(*)::integer from moderation.reports r join moderation.cases c using (case_id)
   where c.subject_id = :'ta_id'), 2, 'but adds no second report from the same member');

-- Refusals -------------------------------------------------------------------

select is(pg_temp.report(:'a_id', 'nothing_registered', :'ta_id', 'spam'), 'kv:invalid',
  'an unregistered subject type is refused');
select is(pg_temp.report(:'a_id', 'profile', gen_random_uuid(), 'spam'), 'kv:not_found',
  'a missing subject is refused');
select is(pg_temp.report(:'a_id', 'profile', :'aa_id', 'spam'), 'kv:invalid',
  'a member cannot report themselves');
select is(pg_temp.report(:'gate_id', 'profile', :'ta_id', 'spam'), 'kv:not_active',
  'an account in the gate cannot report');

-- Privacy and deletion -------------------------------------------------------

select ok(
  not has_table_privilege('authenticated', 'moderation.reports', 'select')
    and not has_table_privilege('authenticated', 'moderation.cases', 'select')
    and not has_table_privilege('authenticated', 'moderation.evidence', 'select'),
  'members cannot read reports, cases or evidence, so the reporter is never shown');

delete from actors.actors where actor_id = :'ta_id';
select is(
  (select snapshot ->> 'display_name' from moderation.evidence e join moderation.cases c using (case_id)
   where c.subject_id = :'ta_id'), 'Target', 'evidence survives the subject''s deletion');

select * from finish();
rollback;
