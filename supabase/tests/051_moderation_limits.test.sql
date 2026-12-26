-- K39: rate limits by action kind and trust tier.
begin;
select plan(20);

create function pg_temp.admit(account uuid, kind text, body text default null) returns text
language plpgsql as $$
declare
  g moderation.admission;
  result text;
begin
  perform tests.set_member(account);
  g := moderation.admit(kind, body);
  result := concat_ws(',', g.decision, coalesce(g.reason_code, '-'));
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- Admit `n` times; the last answer.
create function pg_temp.admit_n(account uuid, kind text, n integer) returns text
language plpgsql as $$
declare
  last text;
begin
  for i in 1 .. n loop
    last := pg_temp.admit(account, kind);
  end loop;
  return last;
end $$;

create function pg_temp.retry_at(account uuid, kind text) returns timestamptz
language plpgsql as $$
declare
  g moderation.admission;
begin
  perform tests.set_member(account);
  g := moderation.admit(kind);
  perform tests.reset_role();
  return g.retry_at;
end $$;

select tests.make_member() as id \gset new_
select tests.make_member() as id \gset old_
select tests.make_member() as id \gset low_
update identity.accounts set created_at = now() - interval '60 days'
where account_id in (:'old_id', :'low_id');
insert into moderation.sanctions (account_id, kind) values (:'low_id', 'warning');

-- Small limits for the test.
update kernel.config set value = '{"count": 3, "period_seconds": 3600}'
where key = 'moderation.limit_follow_new';
update kernel.config set value = '{"count": 5, "period_seconds": 3600}'
where key = 'moderation.limit_follow_standard';

-- Tiers ----------------------------------------------------------------------

select is(moderation.trust_tier(:'new_id'), 'new', 'a young account is new');
select is(moderation.trust_tier(:'old_id'), 'standard', 'an older account is standard');
select is(moderation.trust_tier(:'low_id'), 'low', 'a recent warning makes the tier low');

-- Limits ---------------------------------------------------------------------

select is(pg_temp.admit_n(:'new_id', 'follow', 3), 'allow,-', 'a new account gets its three follows');
select is(pg_temp.admit(:'new_id', 'follow'), 'reject,rate_limited',
  'the fourth is refused');
select ok(
  pg_temp.retry_at(:'new_id', 'follow') > now()
    and pg_temp.retry_at(:'new_id', 'follow') <= now() + interval '1 hour',
  'the refusal says when the window ends');
select is(
  (select count from moderation.rate_counters where account_id = :'new_id' and action_kind = 'follow'),
  3, 'refused writes are not counted');
select is(pg_temp.admit(:'new_id', 'post'), 'allow,-', 'other action kinds are counted apart');

select is(pg_temp.admit_n(:'old_id', 'follow', 5), 'allow,-', 'a standard account has a higher limit');
select is(pg_temp.admit(:'old_id', 'follow'), 'reject,rate_limited', 'and is refused past it');

-- After the window ends: move the counters back an hour.
update moderation.rate_counters set window_start = window_start - interval '1 hour'
where account_id = :'new_id' and action_kind = 'follow';
select is(pg_temp.admit(:'new_id', 'follow'), 'allow,-', 'the account passes after the window ends');

-- Config changes take effect at once.
update kernel.config set value = '{"count": 10, "period_seconds": 3600}'
where key = 'moderation.limit_follow_standard';
select is(pg_temp.admit(:'old_id', 'follow'), 'allow,-', 'raising a config row lifts the limit');
delete from kernel.config where key = 'moderation.limit_page_standard';
select is(pg_temp.admit(:'old_id', 'page'), 'allow,-', 'an action with no row has no limit');

-- 0110: the count and the check are one statement (scripts/db/test-parallel.mjs
-- sends writes on several connections at once).
update kernel.config set value = '{"count": 0, "period_seconds": 3600}'
where key = 'moderation.limit_claim_new';
select is(pg_temp.admit(:'new_id', 'claim'), 'reject,rate_limited', 'a limit of 0 refuses the first write');
select is(
  (select count(*)::integer from moderation.rate_counters
   where account_id = :'new_id' and action_kind = 'claim'),
  0, 'and counts nothing');
select throws_ok(
  format($f$do $x$ begin
    perform tests.set_member(%L);
    perform moderation.admit('post');
    raise exception 'kv:invalid';
  end $x$$f$, :'new_id'),
  'P0001', 'kv:invalid', 'fixture: a write that fails after it was admitted');
select tests.reset_role();
select is(
  (select count from moderation.rate_counters where account_id = :'new_id' and action_kind = 'post'),
  1, 'a write that fails is not counted');

-- Low tier holds posts and comments -------------------------------------------

select is(pg_temp.admit(:'low_id', 'post', 'hello'), 'hold,held_for_review',
  'a low-tier post is held for review');
select is(pg_temp.admit(:'low_id', 'follow'), 'allow,-', 'a low-tier follow is not held');

-- Pruning --------------------------------------------------------------------

select is(moderation.prune_rate_counters(), 1, 'the daily prune drops ended windows only');

select * from finish();
rollback;
