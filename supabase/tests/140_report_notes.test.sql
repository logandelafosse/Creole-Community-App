-- 0111: the note on a report may quote words the word filter blocks or holds.
begin;
select plan(8);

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

create function pg_temp.report(account uuid, subject uuid, note text) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select ''ok'' from (select api.report(''profile'', %L, ''harassment'', %L)) x', subject, note))
$$;

select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset t_
select actors.actor_of(:'a_id') as id \gset aa_
select actors.actor_of(:'t_id') as id \gset ta_
insert into moderation.word_filter (term, list) values ('zzblocked', 'block'), ('zzheld', 'hold');

select is(
  pg_temp.as_account(:'a_id', format(
    'select state from api.create_post(%L, ''en'', ''you zzblocked'')', :'aa_id')),
  'kv:blocked_term', 'a post with a blocked word is still refused');
select is(pg_temp.report(:'a_id', :'ta_id', 'they called me a zzblocked'), 'ok',
  'a report whose note quotes a blocked word is taken');
select is(pg_temp.report(:'b_id', :'ta_id', 'they wrote zzheld'), 'ok',
  'and one that quotes a held word');
select is(
  array(select r.note from moderation.reports r join moderation.cases c using (case_id)
        where c.subject_id = :'ta_id' order by r.note),
  array['they called me a zzblocked', 'they wrote zzheld'], 'the notes are kept as written');
select is(
  (select count(*)::integer from moderation.cases where subject_id = :'ta_id' and state = 'open'), 1,
  'both are on one case');

-- What stays ------------------------------------------------------------------

select is(pg_temp.report(:'a_id', :'ta_id', repeat('x', 1001)), 'kv:invalid',
  'a note over 1,000 characters is refused');
select is(
  (select count from moderation.rate_counters where account_id = :'a_id' and action_kind = 'report'),
  1, 'the report counts towards the report limit');
update kernel.config set value = '{"count": 1, "period_seconds": 86400}'
where key = 'moderation.limit_report_new';
select is(pg_temp.report(:'a_id', :'ta_id', null), 'kv:rate_limited',
  'reports past the limit are refused');

select * from finish();
rollback;
