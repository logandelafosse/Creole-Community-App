-- K32: the gate also reports the account's saved UI language, so a new phone
-- can restore it at sign-in, and api.save_ui_language stores it.

-- get_gate gains a column, so it is dropped and made again with the same rules.
drop function api.get_gate();

-- Where the caller stands at the gate: their access state, the rules version
-- they still have to accept (null when nothing is due), and the UI language
-- saved to the account (null until one is saved).
create function api.get_gate()
returns table (state text, rules_version_due integer, ui_language text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query
    select a.access_state,
           case when identity.rules_accepted(caller) then null
                else identity.current_rules_version() end,
           a.ui_language
    from identity.accounts a
    where a.account_id = caller;
  if not found then
    raise exception 'kv:not_found';
  end if;
end
$$;

-- Saves the caller's UI language. Allowed at every gate step, so the language
-- chosen before sign-up is kept; refused for age_ineligible accounts.
create function api.save_ui_language(lang text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_state text;
  previous text;
begin
  if caller is null then
    raise exception 'kv:unauthenticated';
  end if;
  select a.access_state, a.ui_language into caller_state, previous
  from identity.accounts a where a.account_id = caller;
  if not found then
    raise exception 'kv:not_found';
  end if;
  if caller_state = 'age_ineligible' then
    raise exception 'kv:forbidden';
  end if;
  if save_ui_language.lang is null or save_ui_language.lang not in ('en', 'fr', 'lou') then
    raise exception 'kv:invalid';
  end if;
  if previous is distinct from save_ui_language.lang then
    update identity.accounts a set ui_language = save_ui_language.lang where a.account_id = caller;
    perform kernel.emit('account.ui_language_saved',
      jsonb_build_object('account_id', caller, 'ui_language', save_ui_language.lang));
  end if;
end
$$;

revoke execute on function api.get_gate(), api.save_ui_language(text) from public, anon;
grant execute on function api.get_gate(), api.save_ui_language(text) to authenticated, service_role;
