-- 0169 public feedback: feedback becomes an issue in the public repo (Logan's choice, 2026-12-29).
--
-- Everyone can read the issue, so it must not say who sent it or name anyone who uses the app.
-- The send-feedback function refuses a text that does. It needs the names to look for, and the
-- text still never reaches the database: the names go to the function, not the text here.
--
-- * api.feedback_names(account), service role only: the sender's own name, and, for an active
--   member, the names other members go by. An account still at the sign-up steps, or suspended,
--   gets no other names: the function's yes or no would tell anybody with an email address who
--   is a member.
-- * Member codes are off: the issue no longer carries one, so none is made. A code would tie
--   one person's issues together in public. The table and api.feedback_member_code stay for
--   the apps already installed, which show no code once the setting is off.
--
-- Security summary: one new module function (no API role may run it) and one security definer
-- api wrapper, search_path pinned, executable by service_role only.

create function feedback.names(account uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'own', (select m.display_name
            from actors.actors a join actors.member_profiles m on m.actor_id = a.actor_id
            where a.account_id = names.account),
    'others', coalesce((
      select jsonb_agg(distinct m.display_name)
      from actors.actors a join actors.member_profiles m on m.actor_id = a.actor_id
      where a.account_id <> names.account and m.display_name is not null
        and exists (select from identity.accounts me
                    where me.account_id = names.account and me.access_state = 'active')), '[]'))
$$;
revoke all on function feedback.names(uuid) from public, anon, authenticated, service_role;

create function api.feedback_names(account uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select feedback.names(feedback_names.account)
$$;
revoke execute on function api.feedback_names(uuid) from public, anon, authenticated;
grant execute on function api.feedback_names(uuid) to service_role;

update kernel.config set value = 'false', updated_at = now()
where key = 'feedback.attach_member_code';
