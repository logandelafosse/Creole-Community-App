-- K38: the admission gate, the word filter, sanctions and the registries.
begin;
select plan(30);

-- admit() as a signed-in account, as text "decision,reason,retry_at-set".
create function pg_temp.admit(account uuid, kind text, body text default null) returns text
language plpgsql as $$
declare
  g moderation.admission;
  result text;
begin
  if account is null then
    perform tests.set_anon();
    perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
    perform set_config('role', 'authenticated', true);
  else
    perform tests.set_member(account);
  end if;
  g := moderation.admit(kind, body);
  result := concat_ws(',', g.decision, coalesce(g.reason_code, '-'),
                      case when g.retry_at is null then '-' else 'until' end);
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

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

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset s_
select tests.make_account() as id \gset gate_
select actors.actor_of(:'b_id') as id \gset ba_

-- Registries and reason codes ------------------------------------------------

select is(
  (select authority_fn::text from moderation.scopes where kind = 'global'),
  'moderation.global_authority(uuid,uuid)', 'the global scope is registered');
select set_eq(
  'select code from moderation.reason_codes',
  array['unauthenticated', 'not_active', 'rules_not_accepted', 'suspended',
        'rate_limited', 'blocked_term', 'held_term', 'held_for_review'],
  'every reason code is listed');
select ok(
  not identity.has_role(:'a_id', 'moderator') and not moderation.global_authority(:'a_id', null),
  'a member has no global authority');
insert into identity.roles (account_id, role) values (:'b_id', 'moderator');
select ok(moderation.global_authority(:'b_id', null), 'a moderator has global authority');
select throws_ok(
  $$insert into moderation.hidden_subjects (subject_type, subject_id)
    values ('nothing_registered', gen_random_uuid())$$,
  '23503', null, 'an unregistered subject type cannot be hidden');

-- The gate -------------------------------------------------------------------

select is(pg_temp.admit(:'a_id', 'post', 'Bonjou tout moun'), 'allow,-,-', 'a member passes');
select is(pg_temp.admit(:'a_id', 'follow'), 'allow,-,-', 'no text passes');
select is(pg_temp.admit(null, 'post'), 'reject,unauthenticated,-', 'no account is refused');
select is(pg_temp.admit(:'gate_id', 'post'), 'reject,not_active,-',
  'an account still in the gate is refused');
select is(pg_temp.admit(:'a_id', 'dance'), 'kv:invalid', 'an unknown action kind is refused');
select ok(
  not has_function_privilege('anon', 'moderation.admit(text,text)', 'execute'),
  'anon cannot call admit');

-- Word filter ----------------------------------------------------------------

insert into moderation.word_filter (term, list) values
  ('badword', 'block'), ('iffy', 'hold'), ('cafe noir', 'block'), ('a.b', 'hold');
select throws_ok(
  $$insert into moderation.word_filter (term, list) values ('Capital', 'block')$$,
  '23514', null, 'terms are stored normalized');

select is(pg_temp.admit(:'a_id', 'post', 'that is a BadWord here'), 'reject,blocked_term,-',
  'a block-list term is refused, whatever its case');
select is(pg_temp.admit(:'a_id', 'post', 'badwords are fine'), 'allow,-,-',
  'only whole words match');
select is(pg_temp.admit(:'a_id', 'comment', 'a bit iffy'), 'hold,held_term,-',
  'a hold-list term is held');
select is(pg_temp.admit(:'a_id', 'post', 'iffy and badword'), 'reject,blocked_term,-',
  'block wins over hold');
select is(pg_temp.admit(:'a_id', 'message', 'un CAFÉ   noir'), 'reject,blocked_term,-',
  'accents and spacing are normalized, and phrases match');
select is(pg_temp.admit(:'a_id', 'post', 'axb'), 'allow,-,-',
  'regex characters in a term are taken literally');
select is(pg_temp.admit(:'a_id', 'post', 'a.b'), 'hold,held_term,-',
  'a term with a dot still matches itself');
select is(pg_temp.admit(:'a_id', 'follow'), 'allow,-,-',
  'a write with no text skips the filter');

-- Sanctions ------------------------------------------------------------------

insert into moderation.sanctions (account_id, kind) values (:'s_id', 'warning');
select is(pg_temp.admit(:'s_id', 'follow'), 'allow,-,-', 'a warning does not stop writes');
insert into moderation.sanctions (account_id, kind, starts_at, until)
values (:'s_id', 'suspension', now() - interval '2 days', now() - interval '1 day');
select is(pg_temp.admit(:'s_id', 'follow'), 'allow,-,-', 'an ended suspension does not stop writes');
insert into moderation.sanctions (account_id, kind, until)
values (:'s_id', 'suspension', now() + interval '3 days');
select is(pg_temp.admit(:'s_id', 'follow'), 'reject,suspended,until',
  'a suspended account is refused, with when it ends');
select throws_ok(
  format($$insert into moderation.sanctions (account_id, kind) values (%L, 'suspension')$$, :'s_id'),
  '23514', null, 'a suspension needs an end');

-- Writes pass the gate -------------------------------------------------------

select is(
  pg_temp.as_account(:'s_id', format($$select 'ok' from (select api.follow(%L)) x$$, :'ba_id')),
  'kv:suspended', 'a suspended member cannot follow');
select is(
  pg_temp.as_account(:'s_id', format($$select 'ok' from (select api.block(%L)) x$$, :'ba_id')),
  'ok', 'a suspended member can still block');
select is(
  pg_temp.as_account(:'a_id', $$select 'ok' from (select api.update_my_profile('{"bio":"so iffy"}')) x$$),
  'ok', 'a held term in a profile still saves');
select is(
  pg_temp.as_account(:'a_id', $$select 'ok' from (select api.update_my_profile('{"display_name":"Mr Badword"}')) x$$),
  'kv:blocked_term', 'a blocked term in a profile is refused');
select ok(
  (select coalesce(display_name, '') not ilike '%badword%' from actors.member_profiles
   where actor_id = actors.actor_of(:'a_id')),
  'the refused name was not saved');

-- Rules not accepted (last: a new version stops every member) ----------------

insert into identity.rules_versions (version, body_en)
select coalesce(max(version), 0) + 1, 'rules body for moderation test' from identity.rules_versions;
select is(pg_temp.admit(:'a_id', 'post'), 'reject,rules_not_accepted,-',
  'an account that has not accepted the current rules is refused');

select * from finish();
rollback;
