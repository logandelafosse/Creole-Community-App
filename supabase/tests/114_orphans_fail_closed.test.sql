begin;
select plan(8);

select tests.make_member() as id \gset a_

create function pg_temp.photo() returns uuid language plpgsql as $$
declare
  mid uuid := gen_random_uuid();
begin
  insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes, created_at)
  values (mid, current_setting('t.acct')::uuid, 'post', 'posts',
          current_setting('t.acct') || '/' || mid, 10, 10, 100, now() - interval '3 days');
  return mid;
end $$;
select set_config('t.acct', :'a_id', false);

select pg_temp.photo() as id \gset used_
select pg_temp.photo() as id \gset free_

-- A registered referrer the caller has no privilege on.
create table public.t114_refs (photo uuid);
insert into public.t114_refs values (:'used_id');
insert into media.referrers values ('public', 't114_refs', 'photo');

create role t114_caller nologin bypassrls;
grant t114_caller to current_user;
grant usage on schema media, kernel to t114_caller;
grant select on media.media, media.referrers to t114_caller;
grant execute on function media.orphans(integer), media.referrer_columns(), kernel.config_int(text, integer), kernel.config(text) to t114_caller;
grant select on kernel.config to t114_caller;

-- orphans() runs as its caller. A caller who can't read a referrer must get an error, never
-- a list that leaves that referrer's media out.
set local role t114_caller;
do $$
begin
  perform set_config('t.listed', (select string_agg(o.media_id::text, ',') from media.orphans(500) o), true);
exception when others then
  perform set_config('t.err', sqlstate, true);
end $$;
reset role;
select is(current_setting('t.err', true), '42501', 'a caller who cannot read a referrer is refused');
select is(current_setting('t.listed', true), null, 'and receives no list');

-- Referrers that resolve to nothing usable.
insert into media.referrers values ('public', 't114_missing_table', 'photo');
select throws_ok($$ select * from media.orphans(500) $$, 'kv:invalid',
  'orphans refuses to run when a referrer table does not exist');
delete from media.referrers where table_name = 't114_missing_table';

insert into media.referrers values ('public', 't114_refs', 'no_such_column');
select throws_ok($$ select * from media.orphans(500) $$, 'kv:invalid',
  'orphans refuses to run when a referrer column does not exist');
delete from media.referrers where column_name = 'no_such_column';

alter table public.t114_refs add column label text;
insert into media.referrers values ('public', 't114_refs', 'label');
select throws_ok($$ select * from media.orphans(500) $$, 'kv:invalid',
  'orphans refuses to run when a referrer column is not a uuid');
select throws_ok(format('select media.purge_account(%L)', :'a_id'), 'kv:invalid',
  'purge_account refuses the same way');
delete from media.referrers where column_name = 'label';

select lives_ok($$ select * from media.orphans(500) $$, 'a valid registry runs again');
select ok(
  not exists (select from media.orphans(500) o where o.media_id = :'used_id'),
  'and keeps referenced media');

select * from finish();
rollback;
