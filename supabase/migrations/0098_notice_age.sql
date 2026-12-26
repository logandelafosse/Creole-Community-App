-- 0098 notice age: activity that is delivered late makes no notice.
--
-- notifications.deliver works from the outbox (kernel.domain_events), and what
-- waits there while dispatch-events doesn't run is delivered once it does. A
-- notice is dated when it is made, so old messages, comments and follows would
-- arrive as today's. An event emitted more than
-- notifications.max_event_age_hours ago now makes a notice only when it still
-- matters to the person told:
--   * claim.decided: a moderator's answer, which the claimant waits for;
--   * claim.submitted and group.join_requested: while still waiting for an answer;
--   * event.changed, event.cancelled and event.reminder_due: until the event starts.
-- A message, a comment or a follow stays where it is (the conversation, the
-- post, the follower list).
--
-- deliver still answers for every event, so the dispatcher marks it delivered,
-- and the other routes (screening, forgotten devices) are called as before.
-- The function is written out from its newest version (0051); grants stay.

insert into kernel.config (key, value) values
  ('notifications.max_event_age_hours', '24')
on conflict (key) do nothing;

create or replace function notifications.deliver(event_id bigint)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  ev kernel.domain_events;
  p jsonb;
  kind text;
  actor uuid;
  s_type text;
  s_id uuid;
  args jsonb;
  -- Claims name the page as actor and reach every recipient.
  is_claim boolean;
  -- Event notices go to whoever is going, about the event's post.
  is_event boolean;
  post uuid;
  -- The event hasn't started.
  ahead boolean;
  made integer;
begin
  select e.* into ev from kernel.domain_events e where e.id = deliver.event_id;
  if ev.id is null then
    return 0;
  end if;
  p := ev.payload;
  is_claim := ev.event_type in ('claim.submitted', 'claim.decided');
  is_event := ev.event_type in ('event.changed', 'event.cancelled', 'event.reminder_due');

  case ev.event_type
    when 'message.sent' then
      kind := 'new_message'; actor := p->>'sender_actor_id';
      s_type := 'conversation'; s_id := p->>'conversation_id';
      args := jsonb_build_object('conversation_id', s_id, 'message_id', p->'message_id');
    when 'comment.created' then
      kind := 'reply'; actor := p->>'author_actor_id';
      s_type := 'post'; s_id := p->>'post_id';
      args := jsonb_build_object('post_id', s_id, 'comment_id', p->'comment_id');
    -- A followed page has no account and its managers are not told (v1), so
    -- following a page notifies nobody.
    when 'follow.created' then
      kind := 'new_follower'; actor := p->>'follower_actor_id';
      s_type := 'actor'; s_id := p->>'followee_actor_id';
      args := '{}'::jsonb;
    when 'group.join_requested' then
      kind := 'join_request'; actor := p->>'actor_id';
      s_type := 'group'; s_id := p->>'group_id';
      args := jsonb_build_object('group_id', s_id, 'request_id', p->'request_id');
    when 'claim.submitted' then
      kind := 'claim_submitted'; actor := p->>'page_id';
      s_type := 'claim'; s_id := p->>'claim_id';
      args := jsonb_build_object('claim_id', s_id, 'page_id', actor);
    when 'claim.decided' then
      kind := 'claim_decided'; actor := p->>'page_id';
      s_type := 'claim'; s_id := p->>'claim_id';
      args := jsonb_build_object('claim_id', s_id, 'page_id', actor,
        'result', case when (p->>'approved')::boolean then 'approved' else 'rejected' end);
    -- The organizer and post are read from the event: an import's change
    -- carries no organizer.
    when 'event.changed', 'event.cancelled', 'event.reminder_due' then
      kind := case ev.event_type when 'event.changed' then 'event_changed'
                                 when 'event.cancelled' then 'event_cancelled'
                                 else 'event_reminder' end;
      s_type := 'event'; s_id := p->>'event_id';
      -- A reminder is not sent for an event cancelled or started since the scan.
      select e.organizer_actor_id, e.post_id, e.starts_at > now() into actor, post, ahead
      from events.events e where e.event_id = s_id and (ev.event_type <> 'event.reminder_due'
        or (e.state = 'scheduled' and e.starts_at > now()));
      if actor is null then
        return 0;
      end if;
      args := jsonb_strip_nulls(jsonb_build_object('event_id', s_id, 'post_id', post));
    else
      return 0;
  end case;
  -- Late, as after an outage: only what still matters makes a notice.
  if ev.created_at < now() - make_interval(
       -- At least an hour, at most ten years: a far larger number has no date.
       hours => least(greatest(1, kernel.config_int('notifications.max_event_age_hours', 24)), 87600))
     and not (case ev.event_type
       when 'claim.decided' then true
       when 'claim.submitted' then exists (
         select from actors.claims c where c.claim_id = s_id and c.state = 'pending')
       when 'group.join_requested' then exists (
         select from groups.join_requests q
         where q.request_id = (p->>'request_id')::uuid and q.state = 'pending')
       else is_event and ahead
     end) then
    return 0;
  end if;
  insert into notifications.delivered_events (event_id) values (ev.id) on conflict do nothing;
  if not found then
    return 0;
  end if;

  with r as (
    select r.account
    from (
      select (x->>'account')::uuid as account
      from jsonb_array_elements(coalesce(p->'recipients', '[]'::jsonb)) x
      union
      -- A page actor has no account (null), so it is dropped below.
      select a.account_id
      from jsonb_array_elements_text(coalesce(p->'recipient_actor_ids', '[]'::jsonb)) x
      join actors.actors a on a.actor_id = x::uuid
      union
      select g.account from events.going_accounts(s_id) g (account) where is_event
    ) r
    where r.account is not null
      and actors.actor_of(r.account) is not null
      and (is_claim or (
        actors.actor_of(r.account) is distinct from actor
        and not actors.can_act_as(r.account, actor)
        and not coalesce(graph.hidden_between(actors.actor_of(r.account), actor), true)))
      and notifications.is_on(r.account, kind)
      and (not is_event or content.target_open_to(r.account, 'post', post))
      and case ev.event_type
        when 'comment.created' then
          content.target_open_to(r.account, 'comment', (p->>'comment_id')::uuid)
        when 'group.join_requested' then groups.is_organizer(r.account, s_id)
        when 'claim.submitted' then moderation.global_authority(r.account, null)
        else true
      end
  ),
  -- An unseen row from the same actor about the same subject in the window
  -- takes the new event's time and ids; a seen one is left for a new row.
  folded as (
    update notifications.notifications n
    set created_at = clock_timestamp(), params = args
    from r
    where n.recipient_account_id = r.account and n.type = kind and n.seen_at is null
      and n.subject_type is not distinct from s_type and n.subject_id is not distinct from s_id
      and n.actor_id is not distinct from actor
      and n.created_at > now() - make_interval(
        secs => kernel.config_int('notifications.dedupe_seconds', 600))
    returning n.recipient_account_id
  )
  insert into notifications.notifications
    (recipient_account_id, type, params, actor_id, subject_type, subject_id)
  select r.account, kind, args, actor, s_type, s_id
  from r
  where r.account not in (select f.recipient_account_id from folded f);
  get diagnostics made = row_count;
  return made;
end
$$;

