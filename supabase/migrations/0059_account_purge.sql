-- 0059 the account purge (K97, US-61; architecture 3.7, tech spec 3.12).
--
-- When a deletion's 14 days end, kernel.purge_account(account) erases the
-- account's data. Each module has its own <module>.purge_account(account) and
-- registers it in kernel.purge_steps; the kernel runs the steps in their
-- sort order, top layer down as 3.7 lists them, so no module calls a higher
-- one (invariant 1). One call is one transaction: a step that fails undoes
-- every step. Each step is idempotent, so a failed or repeated run is safe.
--
--   0   identity.require_purge_due  only a deletion_pending account past
--                                   purge_at (kv:not_due), never the last
--                                   admin (kv:last_admin, under 0055's lock)
--   10  notifications   inbox, preferences, push tokens and their tickets;
--                       notices about the member in other inboxes
--   20  events          RSVPs; every event the account made, as the member
--                       or as a page, past or future
--   30  feed            the onboarding mark
--   40  content         every post and comment the account wrote (as the
--                       member or as a page), reactions by the member and on
--                       those posts and comments; revisions go with posts;
--                       their hidden marks and screenings
--   50  messaging       the member's messages (and their hidden marks) and
--                       participant rows, their message policy; a
--                       conversation left with fewer than two people in it
--                       is deleted, with the other person's messages; a read
--                       cursor on a deleted message moves to the one before
--   60  groups          memberships and join requests; an owned group goes
--                       to the longest-serving active co-organizer, or is
--                       archived (group.owner_changed / group.archived)
--   70  graph           follows, blocks and mutes both ways
--   80  moderation      reports the account filed, its sanctions, rate
--                       counters and hidden-profile mark; log rows and
--                       evidence about it are kept (the tombstone, below);
--                       its messages leave the context of other evidence
--   90  media           references to the account's media in every
--                       media.referrers column, then the media rows
--   100 actors          page roles (a page left with no manager is unclaimed,
--                       page.unclaimed), claims, the member actor and profile
--   110 identity        roles, acceptances, active days, invite attempts,
--                       Supabase Auth's audit log rows naming the account,
--                       and the account, by deleting the auth user (as
--                       0007's cleanup does)
--
-- The tombstone (Decision K95, Q2): moderation.actions stays append-only;
-- its two account columns are cleared (the one change 0055's trigger
-- allows), so no log row names the account. What remains of the member in
-- moderation is the former member actor id in cases, actions and evidence,
-- an id that no longer resolves to anyone: that id is the tombstone. Evidence
-- about the member gets tombstoned_at, and moderation.expire_evidence()
-- (daily) deletes it once moderation.evidence_retention_days have passed.
-- Cases and log rows stay (actions.case_id has no on-delete rule).
--
-- kernel.forget(id) rewrites that id to the nil uuid in domain_events
-- payloads and clears kernel.config.updated_by; identity and actors call it
-- for the account id and the member actor id. The purge itself emits no
-- event naming the account.
--
-- Storage: every object of an account lives under `<account_id>/` in the
-- media and claims buckets (media.media's path check), so the
-- delete-account Edge Function (K98) removes that folder; SQL never touches
-- the storage schema. service_role may run api.purge_account and nothing
-- else here; the steps run as the owner, inside kernel.purge_account.

-- kernel: the steps and the runner -------------------------------------------------------

create table kernel.purge_steps (
  fn regprocedure primary key,
  module text not null,
  sort integer not null unique
);
alter table kernel.purge_steps enable row level security;

create function kernel.purge_account(account uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  step regprocedure;
begin
  if purge_account.account is null then
    raise exception 'kv:invalid';
  end if;
  for step in select s.fn from kernel.purge_steps s order by s.sort loop
    execute format('select %s($1)', step::regproc) using purge_account.account;
  end loop;
end
$$;

-- Removes `id` from what the kernel keeps: domain event payloads (the id
-- becomes the nil uuid, so counts by type stay) and config's updated_by.
create function kernel.forget(id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  quoted text := '"' || forget.id::text || '"';
begin
  update kernel.domain_events e
  set payload = replace(e.payload::text, quoted, '"00000000-0000-0000-0000-000000000000"')::jsonb
  where e.payload::text like '%' || quoted || '%';
  update kernel.config c set updated_by = null where c.updated_by = forget.id;
end
$$;

-- identity -------------------------------------------------------------------------------

-- Runs first. Locks the admin rows as identity.change_role does (0055), so a
-- purge and a step-down cannot leave no admin. An account already gone
-- passes (a repeated run).
create function identity.require_purge_due(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  a identity.accounts;
begin
  perform from identity.roles r where r.role = 'admin' order by r.account_id for update;
  select x.* into a from identity.accounts x where x.account_id = require_purge_due.account
  for update;
  if a.account_id is null then
    return;
  end if;
  if a.access_state <> 'deletion_pending' or a.purge_at is null or a.purge_at > now() then
    raise exception 'kv:not_due';
  end if;
  if identity.has_role(a.account_id, 'admin') and not exists (
    select from identity.roles r where r.role = 'admin' and r.account_id <> a.account_id) then
    raise exception 'kv:last_admin';
  end if;
end
$$;

-- Runs last. Deleting the auth user cascades to identity.accounts; rows that
-- only point at the account (invite codes, rules versions, roles granted)
-- keep themselves with that pointer cleared (on delete set null).
create function identity.purge_account(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  delete from identity.roles r where r.account_id = purge_account.account;
  delete from identity.rules_acceptances r where r.account_id = purge_account.account;
  delete from identity.active_days d where d.account_id = purge_account.account;
  delete from identity.invite_attempts i where i.account_id = purge_account.account;
  delete from identity.invite_redemptions i where i.account_id = purge_account.account;
  -- Supabase Auth's audit log names the user in its payload (actor_id, traits.user_id);
  -- reached as 0058 reaches auth.sessions: only where it exists, else a warning.
  begin
    if to_regclass('auth.audit_log_entries') is not null then
      execute 'delete from auth.audit_log_entries where payload::text like $1'
        using '%' || purge_account.account::text || '%';
    end if;
  exception when insufficient_privilege then
    raise warning 'kv: auth audit log not purged (no privilege on auth)';
  end;
  if to_regclass('auth.users') is not null then
    delete from auth.users u where u.id = purge_account.account;
  end if;
  delete from identity.accounts a where a.account_id = purge_account.account;
  perform kernel.forget(purge_account.account);
end
$$;

-- notifications --------------------------------------------------------------------------

create function notifications.purge_account(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(purge_account.account);
begin
  delete from notifications.push_tickets t
  where t.token in (select k.token from notifications.push_tokens k
                    where k.account_id = purge_account.account);
  delete from notifications.push_tokens k where k.account_id = purge_account.account;
  delete from notifications.preferences p where p.account_id = purge_account.account;
  -- The push queue goes with its notifications (on delete cascade).
  delete from notifications.notifications n
  where n.recipient_account_id = purge_account.account
     or n.actor_id = me
     or (n.subject_type = 'actor' and n.subject_id = me);
end
$$;

-- events ---------------------------------------------------------------------------------

-- No event.cancelled goes out: the notice names the organizer and opens the
-- announcing post, and both are gone in this same purge. Going members lost
-- sight of the event when the deletion was requested (0058).
create function events.purge_account(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(purge_account.account);
begin
  delete from events.rsvps r where r.actor_id = me;
  -- RSVPs and reminders go with their events (on delete cascade).
  delete from events.events e
  where e.organizer_actor_id = me or e.account_id = purge_account.account;
end
$$;

-- feed -----------------------------------------------------------------------------------

create function feed.purge_account(account uuid)
returns void
language sql
set search_path = ''
as $$
  delete from feed.suggestions_done d where d.account_id = purge_account.account
$$;

-- content --------------------------------------------------------------------------------

-- A post written as a page goes too: posts.account_id is the account behind
-- it, and a page's post must name one (posts_check1).
create function content.purge_account(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(purge_account.account);
  posts uuid[];
  comments uuid[];
begin
  select coalesce(array_agg(p.post_id), '{}') into posts
  from content.posts p
  where p.author_actor_id = me or p.account_id = purge_account.account;
  select coalesce(array_agg(c.comment_id), '{}') into comments
  from content.comments c
  where c.account_id = purge_account.account or c.post_id = any (posts);
  delete from content.reactions r
  where r.actor_id = me
     or (r.target_type = 'post' and r.target_id = any (posts))
     or (r.target_type = 'comment' and r.target_id = any (comments));
  delete from content.comments c where c.comment_id = any (comments);
  perform moderation.forget_subjects('post', posts);
  perform moderation.forget_subjects('comment', comments);
  -- Revisions go with their posts (on delete cascade).
  delete from content.posts p where p.post_id = any (posts);
end
$$;

-- messaging ------------------------------------------------------------------------------

create function messaging.purge_account(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(purge_account.account);
  convs uuid[];
begin
  if me is null then
    return;
  end if;
  select coalesce(array_agg(p.conversation_id), '{}') into convs
  from messaging.participants p where p.actor_id = me;

  -- Someone who had read up to one of the member's messages keeps their
  -- place: the cursor moves to the last earlier message that stays. With no
  -- such message the cursor goes with the message (on delete cascade).
  with moved as (
    select rc.conversation_id, rc.actor_id, (
      select x.message_id from messaging.messages x
      where x.conversation_id = rc.conversation_id and x.sender_actor_id <> me
        and (x.created_at, x.message_id) < (m.created_at, m.message_id)
      order by x.created_at desc, x.message_id desc limit 1) as prev
    from messaging.read_cursors rc
    join messaging.messages m on m.message_id = rc.last_read_message_id
    where m.sender_actor_id = me and rc.actor_id <> me
  )
  update messaging.read_cursors rc set last_read_message_id = moved.prev
  from moved
  where rc.conversation_id = moved.conversation_id and rc.actor_id = moved.actor_id
    and moved.prev is not null;

  perform moderation.forget_subjects('message', array(
    select m.message_id from messaging.messages m where m.sender_actor_id = me));
  delete from messaging.messages m where m.sender_actor_id = me;
  delete from messaging.participants p where p.actor_id = me;
  delete from messaging.message_policies p where p.actor_id = me;
  delete from messaging.conversations c
  where (c.conversation_id = any (convs) or me = any (c.direct_pair))
    and (select count(*) from messaging.participants p
         where p.conversation_id = c.conversation_id and p.left_at is null) < 2;
end
$$;

-- groups ---------------------------------------------------------------------------------

alter table groups.groups drop constraint groups_state_check;
alter table groups.groups
  add constraint groups_state_check check (state in ('active', 'archived', 'deleted'));

-- An owned group goes to the active organizer who joined first. With none,
-- the group is archived: like a deleted group it leaves every read (they
-- all ask for state 'active'), but its rows stay for an admin to restore.
create function groups.purge_account(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(purge_account.account);
  g uuid;
  heir uuid;
begin
  if me is null then
    return;
  end if;
  for g in
    select m.group_id from groups.memberships m
    join groups.groups x on x.group_id = m.group_id
    where m.actor_id = me and m.role = 'owner' and x.state = 'active'
    order by m.group_id
  loop
    perform from groups.groups x where x.group_id = g for update;
    select m.actor_id into heir
    from groups.memberships m
    join actors.actors a on a.actor_id = m.actor_id
    where m.group_id = g and m.role = 'organizer' and a.status = 'active'
    order by m.joined_at, m.actor_id
    limit 1;
    -- One owner per group: the old owner's row goes first.
    delete from groups.memberships m where m.group_id = g and m.actor_id = me;
    if heir is not null then
      update groups.memberships m set role = 'owner'
      where m.group_id = g and m.actor_id = heir;
      perform kernel.emit('group.owner_changed', jsonb_build_object('group_id', g, 'actor_id', heir));
    else
      update groups.groups x set state = 'archived', updated_at = now() where x.group_id = g;
      perform kernel.emit('group.archived', jsonb_build_object('group_id', g));
    end if;
  end loop;
  delete from groups.memberships m where m.actor_id = me;
  delete from groups.join_requests r where r.actor_id = me;
end
$$;

-- graph ----------------------------------------------------------------------------------

create function graph.purge_account(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(purge_account.account);
begin
  delete from graph.follows f where f.follower_actor_id = me or f.followee_actor_id = me;
  delete from graph.blocks b where b.blocker_actor_id = me or b.blocked_actor_id = me;
  delete from graph.mutes m where m.muter_actor_id = me or m.muted_actor_id = me;
end
$$;

-- moderation -----------------------------------------------------------------------------

insert into kernel.config (key, value) values
  -- Placeholder until Logan sets the retention period (Decision K95, Q2).
  ('moderation.evidence_retention_days', '365')
on conflict (key) do nothing;

-- When the member the evidence is about was purged; null otherwise.
alter table moderation.evidence add column tombstoned_at timestamptz;
create index evidence_tombstoned on moderation.evidence (tombstoned_at)
  where tombstoned_at is not null;

-- Drops hidden marks and screenings of gone subjects; their modules call it.
create function moderation.forget_subjects(subject_type text, ids uuid[])
returns void
language sql
set search_path = ''
as $$
  delete from moderation.hidden_subjects h
  where h.subject_type = forget_subjects.subject_type and h.subject_id = any (forget_subjects.ids);
  delete from moderation.screenings s
  where s.subject_type = forget_subjects.subject_type and s.subject_id = any (forget_subjects.ids);
$$;

-- Evidence is about the member when its snapshot is the member's profile
-- (actor_id), one of their posts or comments (author_actor_id), or one of
-- their messages (the reported message in `messages`). Reports about other
-- people's content keep their evidence on its own clock, but a message
-- snapshot also holds up to five earlier messages: the member's are taken
-- out of it (the rest of the evidence stays).
create function moderation.purge_account(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(purge_account.account);
begin
  delete from moderation.reports r where r.reporter_account_id = purge_account.account;
  delete from moderation.sanctions s where s.account_id = purge_account.account;
  delete from moderation.rate_counters c where c.account_id = purge_account.account;
  update moderation.actions a
  set actor_account_id = nullif(a.actor_account_id, purge_account.account),
      subject_account_id = nullif(a.subject_account_id, purge_account.account)
  where a.actor_account_id = purge_account.account
     or a.subject_account_id = purge_account.account;
  if me is null then
    return;
  end if;
  delete from moderation.hidden_subjects h where h.subject_type = 'profile' and h.subject_id = me;
  update moderation.evidence e set tombstoned_at = now()
  where e.tombstoned_at is null
    and (e.snapshot @> jsonb_build_object('actor_id', me)
         or e.snapshot @> jsonb_build_object('author_actor_id', me)
         or e.snapshot -> 'messages' @> jsonb_build_array(jsonb_build_object(
              'message_id', e.snapshot -> 'message_id', 'sender_actor_id', me)));
  update moderation.evidence e
  set snapshot = jsonb_set(e.snapshot, '{messages}', coalesce((
        select jsonb_agg(x.m order by x.n)
        from jsonb_array_elements(e.snapshot -> 'messages') with ordinality x(m, n)
        where x.m ->> 'sender_actor_id' is distinct from me::text), '[]'))
  where e.snapshot -> 'messages' @> jsonb_build_array(jsonb_build_object('sender_actor_id', me))
    and not e.snapshot -> 'messages' @> jsonb_build_array(jsonb_build_object(
          'message_id', e.snapshot -> 'message_id', 'sender_actor_id', me));
end
$$;

-- Deletes evidence about purged members once the retention period has
-- passed. Returns how many rows went. Daily from pg_cron.
create function moderation.expire_evidence()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  run_id bigint := kernel.start_job('moderation_expire_evidence');
  gone integer;
begin
  delete from moderation.evidence e
  where e.tombstoned_at < now() - make_interval(
    days => kernel.config_int('moderation.evidence_retention_days', 365));
  get diagnostics gone = row_count;
  perform kernel.finish_job(run_id, 'ok', jsonb_build_object('deleted', gone));
  return gone;
end
$$;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-moderation-expire-evidence', '45 9 * * *',
                          'select moderation.expire_evidence()');
  end if;
end
$$;

-- media ----------------------------------------------------------------------------------

-- Every column registered in media.referrers stops naming the account's
-- media (a single id becomes null, an array loses it), then the rows go.
create function media.purge_account(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  ids uuid[];
  r record;
begin
  select array_agg(m.media_id) into ids from media.media m
  where m.owner_account_id = purge_account.account;
  if ids is null then
    return;
  end if;
  for r in
    select x.table_schema, x.table_name, x.column_name, c.data_type
    from media.referrers x
    join information_schema.columns c
      on c.table_schema = x.table_schema and c.table_name = x.table_name
     and c.column_name = x.column_name
  loop
    if r.data_type = 'ARRAY' then
      execute format('update %I.%I set %I = array(select v from unnest(%I) v
                        where not (v = any ($1))) where %I && $1',
        r.table_schema, r.table_name, r.column_name, r.column_name, r.column_name)
        using ids;
    else
      execute format('update %I.%I set %I = null where %I = any ($1)',
        r.table_schema, r.table_name, r.column_name, r.column_name)
        using ids;
    end if;
  end loop;
  delete from media.media m where m.media_id = any (ids);
end
$$;

-- actors ---------------------------------------------------------------------------------

create function actors.purge_account(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(purge_account.account);
  managed uuid[];
  page uuid;
begin
  select coalesce(array_agg(r.page_actor_id), '{}') into managed
  from actors.page_roles r where r.account_id = purge_account.account;
  delete from actors.page_roles r where r.account_id = purge_account.account;
  for page in
    update actors.pages p set claimed = false, updated_at = now()
    where p.actor_id = any (managed) and p.claimed
      and not exists (select from actors.page_roles r where r.page_actor_id = p.actor_id)
    returning p.actor_id
  loop
    perform kernel.emit('page.unclaimed', jsonb_build_object('page_id', page));
  end loop;
  delete from actors.claims c where c.account_id = purge_account.account;
  update actors.claims c set decided_by = null where c.decided_by = purge_account.account;
  if me is not null then
    -- The profile goes with the actor (on delete cascade).
    delete from actors.actors a where a.actor_id = me;
    perform kernel.forget(me);
  end if;
end
$$;

-- The order ------------------------------------------------------------------------------

insert into kernel.purge_steps (sort, module, fn) values
  (0, 'identity', 'identity.require_purge_due(uuid)'),
  (10, 'notifications', 'notifications.purge_account(uuid)'),
  (20, 'events', 'events.purge_account(uuid)'),
  (30, 'feed', 'feed.purge_account(uuid)'),
  (40, 'content', 'content.purge_account(uuid)'),
  (50, 'messaging', 'messaging.purge_account(uuid)'),
  (60, 'groups', 'groups.purge_account(uuid)'),
  (70, 'graph', 'graph.purge_account(uuid)'),
  (80, 'moderation', 'moderation.purge_account(uuid)'),
  (90, 'media', 'media.purge_account(uuid)'),
  (100, 'actors', 'actors.purge_account(uuid)'),
  (110, 'identity', 'identity.purge_account(uuid)');

-- The guard stays first: nothing else may sort at or below it.
alter table kernel.purge_steps add constraint purge_steps_guard_first
  check (sort > 0 or fn = 'identity.require_purge_due(uuid)'::regprocedure);

-- pg_cron runs expire_evidence as postgres; only api.purge_account is granted.
revoke execute on function
  kernel.purge_account(uuid), kernel.forget(uuid), identity.require_purge_due(uuid),
  identity.purge_account(uuid), notifications.purge_account(uuid), events.purge_account(uuid),
  feed.purge_account(uuid), content.purge_account(uuid), messaging.purge_account(uuid),
  groups.purge_account(uuid), graph.purge_account(uuid), moderation.purge_account(uuid),
  moderation.forget_subjects(text, uuid[]), moderation.expire_evidence(),
  media.purge_account(uuid), actors.purge_account(uuid)
from public, anon, authenticated, service_role;

-- api: for the delete-account Edge Function (K98), service role only --------------------

create function api.purge_account(account uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform kernel.purge_account(purge_account.account);
end
$$;

revoke execute on function api.purge_account(uuid) from public, anon, authenticated;
grant execute on function api.purge_account(uuid) to service_role;
