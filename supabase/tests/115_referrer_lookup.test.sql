begin;
select plan(7);

select tests.make_member() as id \gset a_

select gen_random_uuid() as id \gset m_
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes, created_at)
values (:'m_id', :'a_id', 'post', 'posts', :'a_id' || '/' || :'m_id', 10, 10, 100, now() - interval '3 days');

create table public.t115_refs (photo uuid);
insert into media.referrers values ('public', 't115_refs', 'photo');

-- A caller who can read the registry but doesn't bypass its RLS sees no registry rows.
-- referrer_columns must still list every referrer for it, never an empty set.
create role t115_caller nologin;
grant t115_caller to current_user;
grant usage on schema media to t115_caller;
grant select on media.referrers to t115_caller;
grant execute on function media.referrer_columns() to t115_caller;

set local role t115_caller;
select set_config('t.visible', (select count(*)::text from media.referrers), true);
select set_config('t.listed', (select count(*)::text from media.referrer_columns()), true);
reset role;
select is(current_setting('t.visible'), '0', 'the test role cannot read the registry rows');
select is(current_setting('t.listed'), (select count(*)::text from media.referrers),
  'referrer_columns lists every referrer for it');
select ok(exists (select from media.referrer_columns() r where r.table_name = 't115_refs'),
  'including the registered one');

-- purge_account refuses a registry it cannot resolve and leaves the account's media alone.
insert into media.referrers values ('public', 't115_missing_table', 'photo');
select throws_ok(format('select media.purge_account(%L)', :'a_id'), 'kv:invalid',
  'purge_account refuses a referrer whose table does not exist');
delete from media.referrers where table_name = 't115_missing_table';

insert into media.referrers values ('public', 't115_refs', 'no_such_column');
select throws_ok(format('select media.purge_account(%L)', :'a_id'), 'kv:invalid',
  'purge_account refuses a referrer whose column does not exist');
delete from media.referrers where column_name = 'no_such_column';

select is((select count(*) from media.media where owner_account_id = :'a_id'), 1::bigint,
  'and the account''s media rows are still there');

select lives_ok(format('select media.purge_account(%L)', :'a_id'), 'a valid registry purges');

select * from finish();
rollback;
