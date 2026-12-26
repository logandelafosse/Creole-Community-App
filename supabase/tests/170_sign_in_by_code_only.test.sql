-- 0140: the sign-in service's password column stays empty, so an emailed code,
-- Google and Apple are the only ways to sign in. tools/local/e2e.mjs checks the
-- same against the real service on the local stack.
begin;
select plan(8);

insert into auth.users (id, email, encrypted_password) values
  ('00000000-0000-4000-8000-000000170001', 'with@example.test', 'a-hash'),
  ('00000000-0000-4000-8000-000000170002', 'without@example.test', null),
  ('00000000-0000-4000-8000-000000170003', 'empty@example.test', '');

select is(
  (select encrypted_password::text from auth.users where email = 'with@example.test'), '',
  'an account made with a password has none');
select is(
  (select encrypted_password::text from auth.users where email = 'without@example.test'), null,
  'an account made without one is stored as it came');
select is(
  (select encrypted_password::text from auth.users where email = 'empty@example.test'), '',
  'an empty password stays empty');
select is(
  (select count(*)::int from identity.accounts
    where account_id::text like '00000000-0000-4000-8000-00000017000_'), 3,
  'each of them still gets its account');

update auth.users set encrypted_password = 'another-hash' where email = 'without@example.test';
select is(
  (select encrypted_password::text from auth.users where email = 'without@example.test'), '',
  'a password set later is not kept');

update auth.users set email = 'moved@example.test', encrypted_password = 'third-hash'
where email = 'with@example.test';
select is(
  (select encrypted_password::text from auth.users where email = 'moved@example.test'), '',
  'nor one written together with other columns, which are kept');

update auth.users set raw_user_meta_data = '{"name": "Test"}' where email = 'moved@example.test';
select is(
  (select raw_user_meta_data ->> 'name' from auth.users where email = 'moved@example.test'), 'Test',
  'other changes to the row go through');
select is(
  (select count(*)::int from auth.users where encrypted_password <> ''), 0,
  'no account has a password');

select * from finish();
rollback;
