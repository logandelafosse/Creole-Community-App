-- 0101 fewer queued events: settings and repeated steps leave fewer rows in the outbox.
--
-- Every row in kernel.domain_events takes a place in a dispatch-events batch
-- (kernel.dispatch_batch, 100 a minute). Three steps wrote rows that no route needs:
--
--   * api.save_ui_language wrote account.ui_language_saved for each change. Nothing reads
--     it: the gate and push_claim read identity.accounts.ui_language. It writes none now.
--   * A deletion can be asked for and cancelled over and over, and each step writes an
--     event. After identity.deletion_requests_per_day (5) requests in a day, the pending
--     deletion can't be cancelled until the oldest of them is a day old. The limit is on the
--     cancel, so a request always goes through. It doesn't apply in the last day
--     before the purge, so it never costs anyone their account.
--   * graph.block writes block.created once a day for the same two members, however often
--     the block is undone and made again. No route needs it today; it stays as the record
--     of a block (AGENTS.md, invariant 4).
--
-- Each function is written out from its newest version (0041, 0060, 0013); grants stay.

insert into kernel.config (key, value) values
  ('identity.deletion_requests_per_day', '5')
on conflict (key) do nothing;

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
  end if;
end
$$;

-- As in 0060, refused (kv:rate_limited) after too many requests in a day.
create or replace function identity.cancel_deletion(account uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  back_to text;
begin
  perform from identity.roles r where r.role = 'admin' order by r.account_id for update;
  perform from identity.accounts a
  where a.account_id = cancel_deletion.account and a.access_state = 'deletion_pending'
    and a.purge_at <= now() and not identity.is_last_admin(a.account_id)
  for update;
  if found then
    raise exception 'kv:invalid_transition';
  end if;
  if (select count(*) from kernel.domain_events e
      where e.created_at > now() - interval '1 day'
        and e.event_type = 'account.deletion_requested'
        and e.payload->>'account_id' = cancel_deletion.account::text)
       >= greatest(1, kernel.config_int('identity.deletion_requests_per_day', 5))
     and exists (select from identity.accounts a
                 where a.account_id = cancel_deletion.account
                   and a.access_state = 'deletion_pending'
                   and a.purge_at > now() + interval '1 day') then
    raise exception 'kv:rate_limited';
  end if;
  back_to := identity.advance(cancel_deletion.account, 'cancel_deletion');
  update identity.accounts a
  set state_changed_at = case when back_to = 'suspended'
                              then coalesce(a.resume_changed_at, a.state_changed_at)
                              else a.state_changed_at end,
      resume_changed_at = null
  where a.account_id = cancel_deletion.account;
  return back_to;
end
$$;

-- As in 0013, with one event a day for the same two members.
create or replace function graph.block(account uuid, actor uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := graph.me(block.account);
  added integer;
begin
  perform graph.require_other(me, block.actor);

  insert into graph.blocks (blocker_actor_id, blocked_actor_id)
  values (me, block.actor)
  on conflict do nothing;
  get diagnostics added = row_count;

  delete from graph.follows f
  where (f.follower_actor_id = me and f.followee_actor_id = block.actor)
     or (f.follower_actor_id = block.actor and f.followee_actor_id = me);

  -- For moderation and clean-up only; the blocked actor is never notified.
  if added > 0 and not exists (
    select from kernel.domain_events e
    where e.created_at > now() - interval '1 day' and e.event_type = 'block.created'
      and e.payload->>'blocker_actor_id' = me::text
      and e.payload->>'blocked_actor_id' = block.actor::text) then
    perform kernel.emit('block.created', jsonb_build_object(
      'blocker_actor_id', me, 'blocked_actor_id', block.actor));
  end if;
end
$$;
