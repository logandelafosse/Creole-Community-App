-- Reviewed exceptions to the structural invariants. Owner review required
-- (see .github/CODEOWNERS). One row per object and rule, with the reason.
-- Applied after migrations by scripts/db/test-local.sh and the migration runner.
--
-- insert into kernel.invariant_exemptions (object, rule, reason) values
--   ('schema.object', 'rule', 'why this one is safe');

delete from kernel.invariant_exemptions;
