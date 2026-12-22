-- 0068 A new structural rule: write_listed.
--
-- 000_invariants only checked functions named as writes (create_, add_, send_,
-- update_, edit_, set_) or listed in kernel.write_rpcs, so unfollow, leave,
-- delete_post and others were never asked about admit or emit. The rule flags
-- every api function members can call that may change state (volatile) and is
-- neither; supabase/invariant_exemptions.sql lists the ones that are not write
-- RPCs, with the reason.

alter table kernel.invariant_exemptions
  drop constraint invariant_exemptions_rule_check,
  add constraint invariant_exemptions_rule_check check (
    rule in ('rls', 'definer_search_path', 'definer_execute', 'security_invoker',
             'admit', 'emit', 'posts_visible', 'write_listed')
  );
