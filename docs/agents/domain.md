# Domain rules for agents

- Read `CONTEXT.md` before naming anything. Never say "user"; say account, member, or actor.
- An actor is a member or a page. A group is a space, not an actor. A source publishes as a page.
- Everything in the feed is a post. Articles, events, and resources are subjects a post features.
- Access states: `pending_age`, `pending_invite`, `pending_approval`, `pending_rules`, `active`, `suspended`, `deletion_pending`, `age_ineligible`. Only `identity.advance(account, step)` changes them; a trigger refuses any other change.
- Write RPCs that need a participant call `identity.require_participant(auth.uid())` (raises `kv:not_active` or `kv:rules_not_accepted`). RLS policies use `identity.can_participate`, `identity.has_role` and `identity.active_days`.
- Members are 18 or older. The age check stores the result, the method, and the time, never the birth date.
- Modules return codes and parameters, never sentences. Text comes from the catalog.
- Product choices still open are decision issues; build on the default stated in the plan and keep it behind config or one function.
