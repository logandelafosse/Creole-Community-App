-- 0083 Help and feedback: the member's own code for the review screen (US-FB-06;
-- PRD "Help and feedback" 3.3, 3.8, 7 item 1).
--
-- "Check before you send" lists the member code under "Added for you" for a
-- problem. api.feedback_member_code() gives a signed-in member their own code:
-- feedback.member_code_for (0080), the code admit_feedback attaches to their
-- problems, made on first use and the same on every call. With
-- feedback.attach_member_code off it makes and returns nothing (null), and
-- the screen shows no code row.
--
-- * The caller comes from auth.uid(), never from the client. No account in the
--   token is kv:unauthenticated; an under-age (age_ineligible) account is
--   kv:forbidden, as it is for api.feedback_quota: it can use nothing but its
--   gate. A suspended member, or one at the gate, still gets a code, since
--   feedback must reach the team from them (see 0079 on moderation.admit).
-- * Not a write RPC and no moderation.admit: the name carries no write prefix,
--   and admit would refuse the accounts above. It is volatile and members can
--   call it (it may make the row), so supabase/invariant_exemptions.sql lists
--   it under write_listed with the reason (approved by Logan, Dec 23, 2026).
-- * No domain_events row: no other module acts on a member code (invariant 4).
--
-- Security summary: one new module function (no API role may run it) and one
-- security definer api wrapper, search_path pinned, executable by
-- authenticated only (revoked from PUBLIC, anon and service_role). It returns
-- only the caller's own code: no name, picture, email or content.

create function feedback.feedback_member_code(account uuid)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  if feedback_member_code.account is null then
    raise exception 'kv:unauthenticated';
  end if;
  if exists (select from identity.accounts a
             where a.account_id = feedback_member_code.account
               and a.access_state = 'age_ineligible') then
    raise exception 'kv:forbidden';
  end if;
  return feedback.member_code_for(feedback_member_code.account);
end
$$;

revoke all on function feedback.feedback_member_code(uuid)
from public, anon, authenticated, service_role;

-- The caller's code for the review screen; null while attach_member_code is off.
create function api.feedback_member_code()
returns text
language sql
volatile
security definer
set search_path = ''
as $$
  select feedback.feedback_member_code(auth.uid())
$$;

revoke execute on function api.feedback_member_code() from public, anon, service_role;
grant execute on function api.feedback_member_code() to authenticated;
