-- K29: the 18+ age gate.
--
-- The client sends the birth month and year the person entered and the app
-- store's age signal ('adult', 'minor' or 'unknown'). The result is worked out
-- here: adult only when the declared month and year are 18 or more years ago
-- and the store does not say minor. The birth month and year are not stored;
-- only the result (the next access state), the method and the time are.
--
-- With only a month and year, a person counts as 18 from the first day of the
-- month of their 18th birthday. The lawyer review (K108) confirms this.
create function api.submit_age_check(
  birth_year integer,
  birth_month integer,
  store_signal text default 'unknown'
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  signal text := coalesce(submit_age_check.store_signal, 'unknown');
  today date := (now() at time zone identity.config_text('identity.day_time_zone', 'America/Chicago'))::date;
  months integer;
  declared_adult boolean;
  adult boolean;
  next_state text;
begin
  if caller is null then
    raise exception 'kv:unauthenticated';
  end if;
  if submit_age_check.birth_year is null or submit_age_check.birth_month is null
     or submit_age_check.birth_month not between 1 and 12
     or submit_age_check.birth_year < 1900
     or signal not in ('adult', 'minor', 'unknown') then
    raise exception 'kv:invalid';
  end if;

  months := (extract(year from today)::integer - submit_age_check.birth_year) * 12
          + (extract(month from today)::integer - submit_age_check.birth_month);
  if months < 0 then
    raise exception 'kv:invalid';
  end if;

  declared_adult := months >= 18 * 12;
  adult := declared_adult and signal <> 'minor';

  -- Refuses with kv:invalid_transition unless the account is at the age step,
  -- so an ineligible account cannot try again.
  next_state := identity.advance(caller, case when adult then 'age_adult' else 'age_minor' end);

  update identity.accounts a
  set age_checked_at = now(),
      age_method = case
        when (adult and signal = 'adult') or (not adult and signal = 'minor') then 'store_signal'
        else 'self_declared'
      end
  where a.account_id = caller;

  return next_state;
end
$$;

revoke execute on function api.submit_age_check(integer, integer, text) from public, anon;
grant execute on function api.submit_age_check(integer, integer, text) to authenticated, service_role;
