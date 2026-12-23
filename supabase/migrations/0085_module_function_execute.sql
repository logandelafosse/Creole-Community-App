-- 0085 Module functions: EXECUTE only where a member's own query needs it.
--
-- Each module migration ran `alter default privileges in schema <x> revoke
-- execute on functions from public`. A per-schema default can only add to the
-- global one (ALTER DEFAULT PRIVILEGES, Postgres docs), so it never took away
-- the EXECUTE that PUBLIC gets on every new function: a function a later
-- migration adds to a module schema is callable by anon and authenticated
-- unless that migration revokes it by name. Measured on a fresh database at
-- 0082, every module function had been revoked by name or by a later
-- `revoke ... on all functions`, so nothing is open today; this closes the gap
-- for the future and trims the explicit grants to the ones a member's query
-- reaches.
--
-- * Global default for the migration role (postgres, locally and hosted):
--   functions it creates from now on are not executable by PUBLIC. Every
--   function that a role must call gets an explicit grant, as `api` functions
--   already do. Extensions are owned by supabase_admin on Supabase, so their
--   functions keep PUBLIC's EXECUTE. Custom schemas have no per-schema default
--   that grants anon or authenticated (only `public`, `storage` and the
--   GraphQL schemas do), so nothing more is needed per schema.
-- * Every module schema: EXECUTE revoked from public, anon and authenticated
--   on every function, then the 23 grants to authenticated that earlier
--   migrations made are written out again, so the result is the same whatever
--   a hosted database drifted to. Ten are reached by a member's own query (an
--   RLS policy, a security_invoker view, or a security invoker function on
--   that path); the other thirteen are read-only predicates and the
--   moderation gate (see below). service_role grants are unchanged.
--
-- Security summary: no new functions; privileges only go down. pgTAP 122 and
-- the `module_execute` invariant (000) hold the rule.

-- The default below is for the role that runs migrations; stop if that isn't postgres.
do $$
begin
  if current_user <> 'postgres' then
    raise exception 'kv: migrations must run as postgres (running as %)', current_user;
  end if;
end
$$;

alter default privileges for role postgres revoke execute on functions from public;

revoke execute on all functions in schema
  actors, content, events, feed, feedback, graph, groups, identity, kernel, library, media,
  messaging, moderation, notifications, ops, sources
from public, anon, authenticated;

-- Reached by a member's own query ------------------------------------------------------

-- RLS policy posts_visible on content.posts and the content.posts_visible view;
-- security invoker, so its callees below need the grant too.
grant execute on function content.visible_to(uuid, content.posts) to authenticated;
-- RLS policy comments_visible on content.comments and content.comments_visible.
grant execute on function content.comment_visible_to(uuid, content.comments) to authenticated;
-- Storage policy kv_posts_select on storage.objects (post photos).
grant execute on function content.post_photo_visible(uuid) to authenticated;
-- Called by content.visible_to and content.comment_visible_to.
grant execute on function actors.actor_of(uuid) to authenticated;
grant execute on function graph.hidden_between(uuid, uuid) to authenticated;
grant execute on function groups.can_view(uuid, uuid) to authenticated;
-- Policies actors_active and media_visible, the storage policies kv_claims_select,
-- kv_feedback_select, kv_media_insert_own and kv_posts_select, and content.visible_to.
grant execute on function identity.can_participate(uuid) to authenticated;
-- Policy media_visible and storage policy kv_claims_select.
grant execute on function identity.has_role(uuid, text) to authenticated;
-- Realtime policy kv_messaging_join on realtime.messages (private channels).
grant execute on function messaging.may_join(text) to authenticated;
-- The api.actor_view view, and content.visible_to and comment_visible_to.
grant execute on function moderation.is_hidden(text, uuid) to authenticated;

-- Granted by earlier migrations, kept as they were ---------------------------------------
-- Read-only predicates and the moderation gate. Definer functions call them as
-- their owner, and pgTAP calls some as a member; no member query reaches them
-- and the Data API exposes only `api`. Candidates to drop in a change of their own.

grant execute on function actors.can_act_as(uuid, uuid) to authenticated;  -- 0010
grant execute on function graph.follows(uuid, uuid), graph.blocked_between(uuid, uuid),
  graph.may_ask_about(uuid) to authenticated;  -- 0013
grant execute on function groups.may_ask_about(uuid), groups.can_post(uuid, uuid),
  groups.is_organizer(uuid, uuid), groups.member_group_ids(uuid) to authenticated;  -- 0018
grant execute on function identity.participation_problem(uuid),
  identity.require_participant(uuid), identity.active_days(uuid) to authenticated;  -- 0004
grant execute on function moderation.admit(text, text),
  moderation.require(moderation.admission) to authenticated;  -- 0014
