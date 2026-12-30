-- 0170 public feedback: feedback becomes an issue in the public repo (Logan's choice, 2026-12-29).
--
-- Everyone can read the issue, so it must not say who sent it or name anyone who uses the app.
-- The send-feedback function refuses a text that does. It needs the names to look for, and the
-- text still never reaches the database: the names go to the function, not the text here.
--
-- * api.feedback_names(account), service role only: the sender's own name, and, for an active
--   member, the names other members go by. An account still at the sign-up steps, or suspended,
--   gets no other names: the function's yes or no would tell anybody with an email address who
--   is a member.
-- * Each read is counted, at most feedback.daily_checks for one account in a day (UTC), and over
--   it kv:rate_limited. The function's yes or no says whether a name belongs to a member, so
--   without a limit one member could try names all day: a refused text is never admitted, and
--   so never counts toward feedback.daily_limit.
-- * Member codes are off: the issue no longer carries one, so none is made. A code would tie
--   one person's issues together in public. The table and api.feedback_member_code stay for
--   the apps already installed, which show no code once the setting is off.
--
-- Security summary: two new module functions (no API role may run them) and one security definer
-- api wrapper, search_path pinned, executable by service_role only. The counts sit with the other
-- rate limits, in moderation.rate_counters: pruned daily, and gone with the account.

insert into kernel.config (key, value) values ('feedback.daily_checks', '20')
on conflict (key) do nothing;

-- Counts one use of something the account may do max_count times a day; false once there is none
-- left. For what isn't a write, so moderation.admit doesn't count it.
create function moderation.count_daily(account uuid, action_kind text, max_count integer)
returns boolean
language plpgsql
volatile
set search_path = ''
as $$
begin
  insert into moderation.rate_counters as c
    (account_id, action_kind, window_start, period_seconds, count)
  select count_daily.account, count_daily.action_kind,
         date_trunc('day', now(), 'UTC'), 86400, 1
  where count_daily.max_count > 0
  on conflict on constraint rate_counters_pkey
  do update set count = c.count + 1 where c.count < count_daily.max_count;
  return found;
end
$$;
revoke all on function moderation.count_daily(uuid, text, integer)
  from public, anon, authenticated, service_role;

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
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if exists (select from identity.accounts a where a.account_id = feedback_names.account)
     and not moderation.count_daily(
       feedback_names.account, 'feedback_check', kernel.config_int('feedback.daily_checks', 20))
  then
    raise exception 'kv:rate_limited';
  end if;
  return feedback.names(feedback_names.account);
end
$$;
revoke execute on function api.feedback_names(uuid) from public, anon, authenticated;
grant execute on function api.feedback_names(uuid) to service_role;

update kernel.config set value = 'false', updated_at = now()
where key = 'feedback.attach_member_code';
