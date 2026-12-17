-- 0026 hand back leased events a dispatcher run never reached (K49).
--
-- A dispatch-events run stops taking events after its time budget. The rows
-- it claimed but never tried go back at once, without the attempt the claim
-- counted, so the next run (a minute later) takes them instead of waiting out
-- kernel.dispatch_lease_seconds, and no row moves towards parking untried.
-- Only rows still under a live lease are touched: no other run can hold them.

create function kernel.release_events(ids bigint[])
returns integer
language sql
set search_path = ''
as $$
  with released as (
    update kernel.domain_events e
    set locked_until = null, attempts = greatest(e.attempts - 1, 0)
    where e.id = any(release_events.ids) and e.delivered_at is null and e.parked_at is null
      and e.locked_until > now()
    returning 1
  )
  select count(*)::integer from released
$$;

create function api.outbox_release(ids bigint[])
returns integer
language sql
set search_path = ''
as $$ select kernel.release_events(outbox_release.ids) $$;

revoke execute on function kernel.release_events(bigint[]), api.outbox_release(bigint[])
  from public, anon, authenticated;
grant execute on function kernel.release_events(bigint[]), api.outbox_release(bigint[])
  to service_role;
