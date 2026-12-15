-- Checks the test harness itself, so later files can trust it.
begin;
select plan(5);

select ok(tests.make_account() is not null, 'make_account returns an id');

select tests.set_anon();
select is(current_user::text, 'anon', 'set_anon switches to anon');
select tests.reset_role();

select tests.set_member('00000000-0000-0000-0000-000000000001');
select is(current_user::text, 'authenticated', 'set_member switches to authenticated');
select is(auth.uid(), '00000000-0000-0000-0000-000000000001'::uuid, 'auth.uid() is the member');
select tests.reset_role();

select tests.set_service();
select is(current_user::text, 'service_role', 'set_service switches to service_role');
select tests.reset_role();

select * from finish();
rollback;
