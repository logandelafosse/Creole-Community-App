-- 0153 ops: each day's goal counts go to Sentry once (docs/runbook/slo-report.md).
--
-- health-watch sends ops.sli_daily to Sentry, so the goals can be seen and alerted on
-- beside the app's errors. Sentry adds up what it gets and can't be told to replace a
-- number, so a day must not be sent twice.
--
-- * sent_at says when a row was taken for sending; null while it was not. A later roll-up
--   of the same day keeps it, so a count that still moves afterwards (a post edited two
--   days later) changes api.sli_report and not what Sentry has.
-- * api.take_sli_days() marks the rows not taken yet and returns them, in one statement, so
--   two runs can't take the same row. Only the last three complete days, the ones the
--   roll-up still visits: older rows stay as they are, and a row counted
--   before its day was over (a roll-up by hand) waits for the next roll-up.
-- * api.give_back_sli_days() clears the mark when Sentry refused them; the next run takes
--   them again.

alter table ops.sli_daily add column sent_at timestamptz;

create function ops.take_sli_days()
returns table (day date, sli text, good bigint, total bigint)
language sql
set search_path = ''
as $$
  update ops.sli_daily d
  set sent_at = now()
  from (select identity.config_text('identity.day_time_zone', 'America/Chicago') as zone) x
  where d.sent_at is null
    and d.day >= (now() at time zone x.zone)::date - 3
    and (d.rolled_at at time zone x.zone)::date > d.day
  returning d.day, d.sli, d.good, d.total
$$;

-- days: an array of {day, sli}. Returns how many rows it gave back.
create function ops.give_back_sli_days(days jsonb)
returns integer
language sql
set search_path = ''
as $$
  with back as (
    update ops.sli_daily d
    set sent_at = null
    from jsonb_to_recordset(give_back_sli_days.days) b (day date, sli text)
    where d.day = b.day and d.sli = b.sli and d.sent_at is not null
    returning 1
  )
  select count(*)::integer from back
$$;

-- Privileges and api wrappers (service role only) ---------------------------------------------

revoke execute on function ops.take_sli_days(), ops.give_back_sli_days(jsonb)
from public, anon, authenticated, service_role;

create function api.take_sli_days()
returns table (day date, sli text, good bigint, total bigint)
language sql
security definer
set search_path = ''
as $$ select * from ops.take_sli_days() $$;

create function api.give_back_sli_days(days jsonb)
returns integer
language sql
security definer
set search_path = ''
as $$ select ops.give_back_sli_days(give_back_sli_days.days) $$;

revoke execute on function api.take_sli_days(), api.give_back_sli_days(jsonb)
from public, anon, authenticated;
grant execute on function api.take_sli_days(), api.give_back_sli_days(jsonb)
to service_role;
