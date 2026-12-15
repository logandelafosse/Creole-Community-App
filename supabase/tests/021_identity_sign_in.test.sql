-- K27: the sign-in methods list is data, readable before sign-in.
begin;
select plan(5);

select tests.set_anon();
select is(
  (select array_agg(id) from api.list_sign_in_methods()),
  array['google', 'apple', 'email'], 'a visitor gets the enabled methods in order'
);
select tests.reset_role();

update identity.sign_in_methods set enabled = false where id = 'apple';
update identity.sign_in_methods set sort = 0 where id = 'email';
select tests.set_anon();
select is(
  (select array_agg(id) from api.list_sign_in_methods()),
  array['email', 'google'], 'a disabled method disappears and the order follows sort'
);
select tests.reset_role();

select tests.set_member(tests.make_account());
select is(
  (select count(*)::integer from api.list_sign_in_methods()), 2,
  'a signed-in account gets the same list'
);
select tests.reset_role();

select ok(
  not has_function_privilege('anon', 'identity.advance(uuid,text)', 'execute'),
  'a visitor still cannot reach the state machine'
);

select tests.set_anon();
select throws_ok('select count(*) from identity.accounts', '42501', null,
  'a visitor still cannot read accounts');
select tests.reset_role();

select * from finish();
rollback;
