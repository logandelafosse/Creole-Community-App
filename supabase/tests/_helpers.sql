-- Helpers for pgTAP files. Loaded once before the tests run.
-- Every test file runs inside begin ... rollback, so helpers that write
-- (make_account) leave nothing behind.
create schema if not exists tests;
grant usage on schema tests to anon, authenticated, service_role;

-- Act as a signed-in member: role authenticated with the given account id.
-- Sets both the claims object and the older per-claim settings, because
-- auth.uid() reads one or the other depending on the auth version.
create or replace function tests.set_member(account_id uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', account_id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', account_id::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  execute 'set local role authenticated';
end $$;

-- Act as a visitor who is not signed in.
create or replace function tests.set_anon() returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  execute 'set local role anon';
end $$;

-- Act as the server (Edge Functions with the service key).
create or replace function tests.set_service() returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  execute 'set local role service_role';
end $$;

-- Go back to the role that runs migrations.
create or replace function tests.reset_role() returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  execute 'reset role';
end $$;

-- Make a sign-in account and return its id. Call before switching role.
create or replace function tests.make_account(email text default null) returns uuid
language plpgsql as $$
declare
  new_id uuid := gen_random_uuid();
begin
  insert into auth.users (id, email)
  values (new_id, coalesce(email, 'test-' || new_id || '@example.test'));
  return new_id;
end $$;

grant execute on all functions in schema tests to anon, authenticated, service_role;
