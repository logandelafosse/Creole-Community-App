-- People sign in with an emailed code, Google or Apple; the app has no
-- passwords (CONTEXT.md, "Sign-in"). Supabase Auth keeps a password column all
-- the same and has no setting that turns passwords off while the emailed code
-- stays on. This trigger keeps the column empty, whoever writes the row, so a
-- code or a provider is the only way in. Auth answers a password sign-in for an
-- account without a password with its usual "invalid credentials".
--
-- Auth also writes a random password into the row of an account made by an
-- emailed code. Nobody ever sees that one and nothing uses it.

create function identity.keep_password_empty()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.encrypted_password := '';
  return new;
end
$$;
revoke all on function identity.keep_password_empty() from public, anon;

create trigger keep_password_empty_identity
  before insert or update of encrypted_password on auth.users
  for each row
  when (new.encrypted_password <> '')
  execute function identity.keep_password_empty();

-- The accounts that are already there.
update auth.users set encrypted_password = '' where encrypted_password <> '';
