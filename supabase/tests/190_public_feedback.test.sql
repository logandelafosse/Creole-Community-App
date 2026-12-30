-- 0170: what the send-feedback function reads to keep names out of public feedback.
begin;
select plan(13);

create function pg_temp.names(account uuid) returns jsonb
language plpgsql as $$
declare
  got jsonb;
begin
  perform tests.set_service();
  got := api.feedback_names(account);
  perform tests.reset_role();
  return got;
end $$;

create function pg_temp.call_it(who text) returns text
language plpgsql as $$
begin
  if who = 'anon' then perform tests.set_anon(); else perform tests.set_member(who::uuid); end if;
  perform api.feedback_names(gen_random_uuid());
  perform tests.reset_role();
  return 'ok';
exception when others then
  perform tests.reset_role();
  return sqlstate;
end $$;

create function pg_temp.call_me(account uuid, name text) returns void
language sql as $$
  update actors.member_profiles m set display_name = call_me.name
  from actors.actors a where a.actor_id = m.actor_id and a.account_id = call_me.account
$$;

create function pg_temp.at_step(account uuid, step text) returns void
language plpgsql as $$
begin
  perform set_config('identity.advancing', 'on', true);
  update identity.accounts a set access_state = step where a.account_id = at_step.account;
  perform set_config('identity.advancing', '', true);
end $$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset c_
select pg_temp.call_me(:'a_id', 'Odile Fontenot') as _ \gset
select pg_temp.call_me(:'b_id', 'Tijean') as _ \gset
select pg_temp.call_me(:'c_id', null) as _ \gset

select is(pg_temp.call_it('anon'), '42501', 'a visitor cannot read the names');
select is(pg_temp.call_it(:'a_id'), '42501', 'nor can a member');

select is(pg_temp.names(:'a_id') ->> 'own', 'Odile Fontenot', 'the sender''s own name');
select ok(pg_temp.names(:'a_id') -> 'others' ? 'Tijean', 'and the others''');
select ok(not pg_temp.names(:'a_id') -> 'others' ? 'Odile Fontenot', 'their own is not among those');
select is(jsonb_typeof(pg_temp.names(:'c_id') -> 'own'), 'null', 'a member with no name yet has none');

select pg_temp.at_step(:'a_id', 'pending_invite') as _ \gset
select is(pg_temp.names(:'a_id'), '{"own": "Odile Fontenot", "others": []}'::jsonb,
  'an account at the sign-up steps gets no one else''s name');
select is(pg_temp.names(gen_random_uuid()), '{"own": null, "others": []}'::jsonb,
  'an unknown account gets nothing');

select is((select attach_member_code from feedback.public_settings), false,
  'no member code is made or shown');

-- One member can't try names all day.
create function pg_temp.checks(account uuid) returns text
language plpgsql as $$
begin
  perform pg_temp.names(account);
  return 'ok';
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

update kernel.config set value = '2' where key = 'feedback.daily_checks';
select is(array[pg_temp.checks(:'b_id'), pg_temp.checks(:'b_id'), pg_temp.checks(:'b_id')],
  array['ok', 'ok', 'kv:rate_limited'], 'the names are read so many times a day, then no more');
select is((select count from moderation.rate_counters
           where account_id = :'b_id' and action_kind = 'feedback_check'), 2,
  'a refused read is not counted');
update moderation.rate_counters set window_start = window_start - interval '1 day'
where account_id = :'b_id' and action_kind = 'feedback_check';
select is(pg_temp.checks(:'b_id'), 'ok', 'the next day starts again');
update kernel.config set value = '0' where key = 'feedback.daily_checks';
select is(pg_temp.checks(:'c_id'), 'kv:rate_limited', 'at 0 nothing is read, so nothing is sent');

select * from finish();
rollback;
