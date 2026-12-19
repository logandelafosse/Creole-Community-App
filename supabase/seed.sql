-- Local stack only: `supabase start` and `supabase db reset` run this after
-- the migrations. Never applied to hosted projects (migrate.mjs ignores it).
--
-- Day-one data that dev and prod need too (config keys, rules version 1, the
-- reason codes, the word filter, organization types, notification types, the
-- sign-up mode, the Jou Jòrdi, Nouzòt and Chinbo pages, the Music and
-- Louisiana History groups, the suggestion list) is in the migrations, last
-- in 0061_seed_beta.sql. This file adds only what the local stack needs.
--
-- Placeholders ---------------------------------------------------------------------------
-- Every hosted placeholder value is listed in one place: the "Placeholders for
-- Logan" section at the top of supabase/migrations/0061_seed_beta.sql.
-- Local-only values:
--   LOCAL-INVITE: a local invite code good for 10000 sign-ups (below).
--   Google and Apple sign-in are off locally (below).

-- Google and Apple need provider keys the local stack doesn't have, so only
-- the email code shows on the sign-in screen.
update identity.sign_in_methods set enabled = false where id in ('google', 'apple');

-- An invite code for local sign-ups: LOCAL-INVITE. On hosted projects the
-- owner makes codes with scripts/db/bootstrap.mjs instead.
insert into identity.invite_codes (code_hash, max_uses)
values (identity.invite_hash('LOCAL-INVITE'), 10000)
on conflict (code_hash) do nothing;
