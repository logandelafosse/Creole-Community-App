-- Reviewed exceptions to the structural invariants. Owner review required
-- (see .github/CODEOWNERS). One row per object and rule, with the reason.
-- Applied after migrations by scripts/db/test-local.sh and the migration runner.
--
-- insert into kernel.invariant_exemptions (object, rule, reason) values
--   ('schema.object', 'rule', 'why this one is safe');

delete from kernel.invariant_exemptions;

insert into kernel.invariant_exemptions (object, rule, reason) values
  ('graph.block(uuid,uuid)', 'admit',
   'Blocking is a safety step: a suspended or rate-limited member must still be able to block.'),
  ('api.block(uuid)', 'admit',
   'Thin wrapper over graph.block, which is exempt so anyone can always block.'),
  ('api.create_invite_codes(integer,integer,timestamp with time zone)', 'admit',
   'Admin-only (identity.require_admin); makes invite codes, not member content.'),
  ('api.set_signup_mode(text)', 'admit',
   'Admin-only (identity.require_admin); a sign-up setting, not member content.');
