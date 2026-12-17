-- K49: the screening backlog, swept again after an outage or while screening was off.
begin;
select plan(15);

create function pg_temp.as_service(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

create function pg_temp.post(account uuid, body text) returns uuid language plpgsql as $$
declare
  id uuid;
begin
  perform tests.set_member(account);
  select post_id into id from api.create_post(acting_as => actors.actor_of(account),
    content_language => 'en', text => body);
  perform tests.reset_role();
  return id;
end $$;

create function pg_temp.comment(account uuid, post uuid, body text) returns uuid
language plpgsql as $$
declare
  id uuid;
begin
  perform tests.set_member(account);
  select comment_id into id from api.add_comment(post => post, text => body,
    acting_as => actors.actor_of(account));
  perform tests.reset_role();
  return id;
end $$;

-- The backlog as the server sees it: "type:label" in order, labels from pg_temp.names.
create temporary table names (id uuid primary key, label text);
grant select on names to service_role;
create function pg_temp.backlog(args text default '') returns text language sql as $$
  select pg_temp.as_service(format(
    'select coalesce(string_agg(b.subject_type || '':'' || n.label, '' ''), '''')
     from api.screening_backlog(%s) b join pg_temp.names n on n.id = b.subject_id', args))
$$;

select tests.make_member() as id \gset a_
delete from kernel.config where key like 'moderation.limit\_%';
insert into moderation.word_filter (term, list) values ('zzheld', 'hold');

insert into pg_temp.names values
  (pg_temp.post(:'a_id', 'Oldest, never screened'), 'pending'),
  (pg_temp.post(:'a_id', 'Old, provider failed'), 'error'),
  (pg_temp.post(:'a_id', 'Old, passed'), 'passed'),
  (pg_temp.post(:'a_id', 'Old, deleted'), 'deleted'),
  (pg_temp.post(:'a_id', 'Old, edited just now'), 'edited'),
  (pg_temp.post(:'a_id', 'Old zzheld words'), 'held'),
  (pg_temp.post(:'a_id', 'Written just now'), 'new');
insert into pg_temp.names values (pg_temp.comment(:'a_id',
  (select id from pg_temp.names where label = 'passed'), 'An old comment'), 'comment');
-- Age them: minutes old, by label.
update content.posts p set created_at = now() - make_interval(mins => a.mins)
from pg_temp.names n join (values ('pending', 180), ('error', 179), ('passed', 178),
  ('deleted', 177), ('edited', 176), ('held', 175)) a (label, mins) using (label)
where p.post_id = n.id;
update content.comments c set created_at = now() - interval '130 minutes'
from pg_temp.names n where n.id = c.comment_id and n.label = 'comment';
update content.posts set screening_state = 'error'
where post_id = (select id from pg_temp.names where label = 'error');
update content.posts set screening_state = 'passed'
where post_id = (select id from pg_temp.names where label = 'passed');
update content.posts set state = 'deleted', deleted_at = now()
where post_id = (select id from pg_temp.names where label = 'deleted');
update content.posts set edited_at = now() - interval '1 minute'
where post_id = (select id from pg_temp.names where label = 'edited');

-- Who may call ------------------------------------------------------------------------
select ok(
  has_function_privilege('service_role', 'api.screening_backlog(integer,integer)', 'execute')
  and has_function_privilege('service_role', 'api.screening_timeout_ms()', 'execute'),
  'the server may read the backlog and the provider time limit');
select ok(
  not has_function_privilege('authenticated', 'api.screening_backlog(integer,integer)', 'execute')
  and not has_function_privilege('anon', 'api.screening_backlog(integer,integer)', 'execute')
  and not has_function_privilege('authenticated', 'api.screening_timeout_ms()', 'execute')
  and not has_function_privilege('anon', 'api.screening_timeout_ms()', 'execute'),
  'members and visitors may not');

-- The backlog -------------------------------------------------------------------------
select is(pg_temp.backlog(), 'post:pending post:error post:held comment:comment',
  'old posts and comments still pending or in error, oldest first');
select is(pg_temp.backlog('n => 2'), 'post:pending post:error', 'n caps the batch');
select is(pg_temp.backlog('older_than_minutes => 0'),
  'post:pending post:error post:held comment:comment post:edited post:new',
  'a shorter wait takes newer writes and edits too');
select is(pg_temp.backlog('older_than_minutes => 150'), 'post:pending post:error post:held',
  'a longer wait leaves out newer ones');
select ok(pg_temp.backlog() !~ 'passed|deleted',
  'screened and deleted content is never listed');

-- Ordered by the last attempt, so items that keep failing don't hold back newer ones.
create function pg_temp.fail_again() returns text language sql as $$
  select pg_temp.as_service(format(
    'select api.record_screening(''post'', %L, %L, ''{"outcome": "error"}'')',
    (select id from pg_temp.names where label = 'error'),
    encode(sha256(convert_to('Old, provider failed', 'UTF8')), 'hex')))
$$;
select pg_temp.fail_again() as out \gset ignored_
update moderation.screenings set screened_at = now() - interval '200 minutes'
where subject_id = (select id from pg_temp.names where label = 'error');
select is(pg_temp.backlog(), 'post:pending post:error post:held comment:comment',
  'an item goes by its last attempt, or when it was written if later');
select pg_temp.fail_again() as out \gset ignored_
select is(pg_temp.backlog(), 'post:pending post:held comment:comment post:error',
  'an error recorded again for the same text counts as a new attempt');
update kernel.config set value = '1' where key = 'moderation.screening_sweep_batch';
select is(pg_temp.backlog(), 'post:pending', 'the batch size defaults to kernel.config');
update kernel.config set value = '176' where key = 'moderation.screening_sweep_after_minutes';
select is(pg_temp.backlog('n => 10'), 'post:pending post:error',
  'and so does the wait');

-- Time limit and cron -----------------------------------------------------------------
update kernel.config set value = '5000' where key = 'moderation.screening_timeout_ms';
select is(pg_temp.as_service('select api.screening_timeout_ms()::text'), '5000',
  'the provider time limit comes from kernel.config');
update kernel.config set value = '600000' where key = 'moderation.screening_timeout_ms';
select is(pg_temp.as_service('select api.screening_timeout_ms()::text'), '20000',
  'at most 20 seconds');
select is(moderation.screening_sweep_tick(), null, 'the sweep tick is a no-op until configured');
select ok(pg_get_functiondef('moderation.screening_sweep_tick()'::regprocedure)
            ~ 'timeout_milliseconds := 120000',
  'and waits as long as a sweep may run (about two minutes)');

select * from finish();
rollback;
