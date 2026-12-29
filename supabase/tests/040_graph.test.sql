-- K37: follows, blocks and mutes, and the predicate that hides actors.
begin;
select plan(40);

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

create function pg_temp.call(account uuid, fn text, actor uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format('select ''ok'' from (select api.%s(%L)) x', fn, actor))
$$;

create function pg_temp.rel(account uuid, actor uuid) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select row(following, followed_by, blocking, muting)::text from api.relationship(%L)', actor))
$$;

create function pg_temp.names(account uuid, sql text) returns text
language sql as $$
  select pg_temp.as_account(account, format('select coalesce(string_agg(name, '','' order by name), '''') from (%s) x', sql))
$$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset c_
select tests.make_account() as id \gset gate_
select actors.actor_of(:'a_id') as id \gset aa_
select actors.actor_of(:'b_id') as id \gset ba_
select actors.actor_of(:'c_id') as id \gset ca_
update actors.member_profiles set display_name = 'Ada' where actor_id = :'aa_id';
update actors.member_profiles set display_name = 'Bea' where actor_id = :'ba_id';
update actors.member_profiles set display_name = 'Cal' where actor_id = :'ca_id';

-- Follow ----------------------------------------------------------------------------

select is(pg_temp.call(:'a_id', 'follow', :'ba_id'), 'ok', 'a follow is one call');
select ok(graph.follows(:'aa_id', :'ba_id'), 'and needs no approval');
select is(
  (select count(*)::int from kernel.domain_events
   where event_type = 'follow.created' and payload ->> 'followee_actor_id' = :'ba_id'),
  1, 'follow.created is recorded for the followed member');
select is(pg_temp.call(:'a_id', 'follow', :'ba_id'), 'ok', 'following again is fine');
select is(
  (select count(*)::int from kernel.domain_events
   where event_type = 'follow.created' and payload ->> 'followee_actor_id' = :'ba_id'),
  1, 'and records no second event');
select is(pg_temp.call(:'a_id', 'follow', :'aa_id'), 'kv:invalid', 'nobody follows themselves');
select is(pg_temp.call(:'a_id', 'follow', gen_random_uuid()), 'kv:not_found', 'an unknown actor');
select is(pg_temp.call(:'gate_id', 'follow', :'ba_id'), 'kv:not_active',
  'an account at the gate cannot follow');

select is(pg_temp.call(:'c_id', 'follow', :'ba_id'), 'ok', 'a second follower');
select is(pg_temp.names(:'b_id', format('select * from api.followers(%L)', :'ba_id')), 'Ada,Cal',
  'followers lists both');
select is(pg_temp.names(:'c_id', format('select * from api.following(%L)', :'aa_id')), 'Bea',
  'anyone can see whom a member follows');
select is(pg_temp.rel(:'b_id', :'aa_id'), '(f,t,f,f)', 'the followed member sees "follows you"');

-- A member who has not accepted the current rules.
select tests.make_member() as id \gset d_
delete from identity.rules_acceptances where account_id = :'d_id';
select is(pg_temp.rel(:'d_id', :'aa_id'), 'kv:rules_not_accepted',
  'a member who has not accepted the current rules is refused');

-- Paging.
select is(
  pg_temp.as_account(:'b_id', format(
    'select count(*)::text from api.followers(%L, page_size => 1)', :'ba_id')),
  '1', 'page size limits rows');
select is(
  pg_temp.as_account(:'b_id', format(
    'select count(*)::text from api.followers(%L, now(), null)', :'ba_id')),
  'kv:invalid', 'a cursor needs both parts');

select is(pg_temp.call(:'c_id', 'unfollow', :'ba_id'), 'ok', 'unfollow');
select ok(not graph.follows(:'ca_id', :'ba_id'), 'is gone');
select is(pg_temp.call(:'c_id', 'unfollow', :'ba_id'), 'ok', 'unfollowing again is fine');

-- Block -----------------------------------------------------------------------------

select is(pg_temp.call(:'b_id', 'follow', :'aa_id'), 'ok', 'Bea follows Ada back');
select is(pg_temp.call(:'a_id', 'block', :'ba_id'), 'ok', 'Ada blocks Bea');
select ok(not graph.follows(:'aa_id', :'ba_id') and not graph.follows(:'ba_id', :'aa_id'),
  'neither follows the other after a block');
select ok(graph.hidden_between(:'aa_id', :'ba_id') and graph.hidden_between(:'ba_id', :'aa_id'),
  'hidden both ways');
select ok(graph.blocked_between(:'ba_id', :'aa_id'), 'blocked_between is symmetric');
select ok(exists (select from kernel.domain_events where event_type = 'block.created'
                  and payload ->> 'blocked_actor_id' = :'ba_id'), 'block.created is recorded');
select is(pg_temp.call(:'b_id', 'follow', :'aa_id'), 'kv:not_found',
  'the blocked member cannot follow, and is not told why');
select is(pg_temp.call(:'a_id', 'follow', :'ba_id'), 'kv:not_found',
  'nor can the blocker until they unblock');
select is(pg_temp.rel(:'b_id', :'aa_id'), '(f,f,f,f)', 'the blocked member cannot see the block');
select is(pg_temp.names(:'a_id', 'select * from api.my_blocked()'), 'Bea', 'the blocker sees it');
select is(pg_temp.names(:'b_id', 'select * from api.my_blocked()'), '', 'the blocked one sees nothing');
select is(pg_temp.names(:'b_id', format('select * from api.following(%L)', :'ca_id')), '',
  'lists hide...');
select is(pg_temp.call(:'c_id', 'follow', :'aa_id'), 'ok', '...and Cal follows Ada');
select is(pg_temp.names(:'b_id', format('select * from api.following(%L)', :'ca_id')), '',
  'so Bea does not see Ada in Cal''s list');

-- Only the people involved can ask the predicates.
select is(
  pg_temp.as_account(:'c_id', format('select graph.blocked_between(%L, %L)::text', :'aa_id', :'ba_id')),
  'false', 'a third member cannot test for a block between two others');

select is(pg_temp.call(:'a_id', 'unblock', :'ba_id'), 'ok', 'unblock');
select ok(not graph.hidden_between(:'aa_id', :'ba_id'), 'no longer hidden');

-- Mute ------------------------------------------------------------------------------

select is(pg_temp.call(:'a_id', 'mute', :'ca_id'), 'ok', 'Ada mutes Cal');
select ok(graph.hidden_between(:'aa_id', :'ca_id') and not graph.hidden_between(:'ca_id', :'aa_id'),
  'a mute hides for the muter only');
select is(pg_temp.rel(:'b_id', :'ca_id'), '(f,f,f,f)',
  'muting is false when only somebody else mutes them');
select ok(
  not exists (select from kernel.domain_events where payload::text like '%' || :'ca_id' || '%'
              and event_type not in ('follow.created')),
  'the muted member gets no event');

-- Only graph reads its block and mute tables ------------------------------------------

select is(
  (select coalesce(string_agg(format('%I.%I', n.nspname, p.proname), ', '), '')
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname <> 'graph' and n.nspname in (select tests.module_schemas() union select 'api')
     and p.prosrc ~ 'graph\.(blocks|mutes)\M')
  || (select coalesce(string_agg(format('%I.%I', n.nspname, c.relname), ', '), '')
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('v', 'm') and n.nspname <> 'graph'
        and pg_get_viewdef(c.oid) ~ 'graph\.(blocks|mutes)\M'),
  '', 'no other module reads graph.blocks or graph.mutes');

select * from finish();
rollback;
