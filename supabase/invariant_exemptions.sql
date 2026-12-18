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

insert into kernel.invariant_exemptions (object, rule, reason) values
  ('notifications.set_preference(uuid,text,boolean)', 'admit',
   'A member''s own notification toggle, not content; exempt from admit by spec 4.15.'),
  ('notifications.set_preference(uuid,text,boolean)', 'emit',
   'Notifications emit no events (spec 4.15); no other module reads the toggles.'),
  ('api.set_preference(text,boolean)', 'admit',
   'Thin wrapper over notifications.set_preference, which is exempt from admit.'),
  ('api.set_preference(text,boolean)', 'emit',
   'Thin wrapper over notifications.set_preference, which emits nothing.'),
  ('notifications.register_push_token(uuid,text,text)', 'admit',
   'A member''s own device token, not content; token RPCs are exempt from admit by spec 4.15.'),
  ('notifications.register_push_token(uuid,text,text)', 'emit',
   'Notifications emit no events (spec 4.15); only push delivery reads the tokens.'),
  ('api.register_push_token(text,text)', 'admit',
   'Thin wrapper over notifications.register_push_token, which is exempt from admit.'),
  ('api.register_push_token(text,text)', 'emit',
   'Thin wrapper over notifications.register_push_token, which emits nothing.'),
  ('notifications.remove_push_token(uuid,text)', 'admit',
   'Removes the caller''s own device token so sign-out always works; exempt from admit by spec 4.15.'),
  ('notifications.remove_push_token(uuid,text)', 'emit',
   'Notifications emit no events (spec 4.15); only push delivery reads the tokens.'),
  ('api.remove_push_token(text)', 'admit',
   'Thin wrapper over notifications.remove_push_token, which is exempt from admit.'),
  ('api.remove_push_token(text)', 'emit',
   'Thin wrapper over notifications.remove_push_token, which emits nothing.');

insert into kernel.invariant_exemptions (object, rule, reason) values
  ('api.request_deletion()', 'admit',
   'A member must be able to delete their account even while suspended, rate-limited or still at the gate (store rules on in-app deletion); it changes the account, not content.'),
  ('api.request_deletion()', 'emit',
   'identity.advance emits account.deletion_requested in the same transaction; a second emit here would duplicate it.'),
  ('api.cancel_deletion()', 'admit',
   'Only a deletion_pending account can cancel, and admit refuses every account that is not active; it restores the account, not content.'),
  ('api.cancel_deletion()', 'emit',
   'identity.advance emits account.deletion_cancelled in the same transaction; a second emit here would duplicate it.');
