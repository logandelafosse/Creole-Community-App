-- Local stack only: `supabase start` and `supabase db reset` run this after
-- the migrations. Never applied to hosted projects (migrate.mjs ignores it).

-- Google and Apple need provider keys the local stack doesn't have, so only
-- the email code shows on the sign-in screen.
update identity.sign_in_methods set enabled = false where id in ('google', 'apple');

-- An invite code for local sign-ups: LOCAL-INVITE.
insert into identity.invite_codes (code_hash, max_uses)
values (identity.invite_hash('LOCAL-INVITE'), 10000)
on conflict (code_hash) do nothing;
