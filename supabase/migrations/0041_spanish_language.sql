-- 0041 Spanish UI language: es joins en, fr and lou as a language a member
-- can choose for the interface. The account column, the sign-up metadata,
-- api.save_ui_language and api.get_rules accept it. There is no Spanish rules
-- body, so get_rules('es') returns the English body with body_lang 'en'.
-- Only the language lists change; the functions are otherwise as before
-- (0004, 0008, 0009), and create or replace keeps their grants.

alter table identity.accounts drop constraint accounts_ui_language_check;
alter table identity.accounts add constraint accounts_ui_language_check
  check (ui_language in ('en', 'fr', 'lou', 'es'));

create or replace function identity.on_auth_user_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  lang text := new.raw_user_meta_data ->> 'ui_language';
begin
  insert into identity.accounts (account_id, ui_language)
  values (new.id, case when lang in ('en', 'fr', 'lou', 'es') then lang end)
  on conflict (account_id) do nothing;
  return new;
end
$$;

create or replace function api.save_ui_language(lang text)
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
  if save_ui_language.lang is null or save_ui_language.lang not in ('en', 'fr', 'lou', 'es') then
    raise exception 'kv:invalid';
  end if;
  if previous is distinct from save_ui_language.lang then
    update identity.accounts a set ui_language = save_ui_language.lang where a.account_id = caller;
    perform kernel.emit('account.ui_language_saved',
      jsonb_build_object('account_id', caller, 'ui_language', save_ui_language.lang));
  end if;
end
$$;

create or replace function api.get_rules(lang text default 'en')
returns table (version integer, body text, body_lang text, accepted boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  caller uuid := auth.uid();
  caller_state text;
begin
  if caller is null then
    raise exception 'kv:unauthenticated';
  end if;
  select a.access_state into caller_state from identity.accounts a where a.account_id = caller;
  if not found then
    raise exception 'kv:not_found';
  end if;
  if caller_state = 'age_ineligible' then
    raise exception 'kv:forbidden';
  end if;
  if get_rules.lang is null or get_rules.lang not in ('en', 'fr', 'lou', 'es') then
    raise exception 'kv:invalid';
  end if;
  return query
    with chosen as (
      select r.version as v,
             case get_rules.lang
               when 'fr' then nullif(btrim(r.body_fr), '')
               when 'lou' then nullif(btrim(r.body_lou), '')
               -- No Spanish body exists yet: English comes back.
               when 'es' then null::text
               else r.body_en
             end as localized,
             r.body_en
      from identity.rules_versions r
      where r.version = identity.current_rules_version()
    )
    select c.v,
           coalesce(c.localized, c.body_en),
           case when c.localized is null then 'en' else get_rules.lang end,
           exists (
             select from identity.rules_acceptances ra
             where ra.account_id = caller and ra.version = c.v
           )
    from chosen c;
end
$$;
