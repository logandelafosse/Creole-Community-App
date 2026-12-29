-- 0159 relationship: who the caller is gets worked out once per call, not two to four times or more.
--
-- graph.relationship starts with a WITH query that asks graph.me for the caller's actor, and
-- graph.me also checks that the caller may take part. Postgres folds a plain WITH query that is
-- named once into the main one, so graph.me ran again in each place that uses me.id: two to
-- four times per call, depending on the plan Postgres picks, and once more per matching row when
-- it reads graph.mutes from end to end and several people mute the same actor. MATERIALIZED makes it run once and keep the
-- answer. That word is the only change; the answers and the refusals are the same.
--
-- Security summary: no table, right or policy changes. The function still runs with its
-- caller's rights and an empty search_path, and only service_role is granted it: members call
-- api.relationship.
create or replace function graph.relationship(account uuid, actor uuid)
returns table (following boolean, followed_by boolean, blocking boolean, muting boolean)
language sql
stable
set search_path = ''
as $$
  with me as materialized (select graph.me(relationship.account) as id)
  select
    graph.follows(me.id, relationship.actor),
    graph.follows(relationship.actor, me.id),
    exists (select from graph.blocks k
            where k.blocker_actor_id = me.id and k.blocked_actor_id = relationship.actor),
    exists (select from graph.mutes m
            where m.muter_actor_id = me.id and m.muted_actor_id = relationship.actor)
  from me
$$;
