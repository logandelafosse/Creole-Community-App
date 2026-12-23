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

-- write_listed: api functions members can call that change state but are not
-- write RPCs (no admit gate, no event required), with the reason. A new
-- volatile api function fails 000_invariants until it is a write RPC (named
-- create_/add_/send_/update_/edit_/set_ or in kernel.write_rpcs) or listed here.
-- List approved by Logan, Dec 22, 2026.
insert into kernel.invariant_exemptions (object, rule, reason) values
  ('api.accept_rules(integer)', 'write_listed',
   'A gate step: the caller accepts the current rules. admit refuses accounts still at the gate.'),
  ('api.submit_age_check(integer,integer,text)', 'write_listed',
   'A gate step: the caller''s own age check, before admit applies.'),
  ('api.redeem_invite(text)', 'write_listed',
   'A gate step: the caller redeems an invite code, before admit applies.'),
  ('api.approve_account(uuid,boolean)', 'write_listed',
   'Admin-only (identity.require_admin); moves an account through the gate, not member content.'),
  ('api.save_ui_language(text)', 'write_listed',
   'The caller''s own interface language setting, not content.'),
  ('api.touch_active_day()', 'write_listed',
   'Counts the caller''s active days for the group-creation rule; not content.'),
  ('api.mark_read(uuid,uuid)', 'write_listed',
   'The caller''s own read marker in a conversation; not content.'),
  ('api.mark_seen(uuid)', 'write_listed',
   'The caller''s own seen marker on notifications; not content.'),
  ('api.request_link_preview(text)', 'write_listed',
   'Caches a link preview for the composer; content.request_link_preview calls admit (unfurl). The post that uses it is the write.'),
  ('api.delete_post(uuid)', 'write_listed',
   'Removes the caller''s own post and emits; removing your own content must work while suspended, so no admit.'),
  ('api.delete_comment(uuid)', 'write_listed',
   'Removes the caller''s own comment and emits; removing your own content must work while suspended, so no admit.'),
  ('api.leave_conversation(uuid)', 'write_listed',
   'The caller leaves a conversation and it emits; leaving must work while suspended, so no admit.'),
  ('api.leave(uuid)', 'write_listed',
   'The caller leaves a group; leaving must work while suspended. Group pages read memberships directly, so no event.'),
  ('api.unfollow(uuid)', 'write_listed',
   'Undoes the caller''s follow; must work while suspended. Feeds read graph.follows directly, so no event.'),
  ('api.unblock(uuid)', 'write_listed',
   'Undoes the caller''s block (block is exempt from admit too). Readers ask graph.hidden_between, so no event.'),
  ('api.mute(uuid)', 'write_listed',
   'A private mute: safety, so no admit. Readers ask graph.hidden_between, so no event.'),
  ('api.unmute(uuid)', 'write_listed',
   'Undoes the caller''s mute. Readers ask graph.hidden_between, so no event.');

-- Approved by Logan, Dec 23, 2026 (help and feedback, US-FB-06).
insert into kernel.invariant_exemptions (object, rule, reason) values
  ('api.feedback_member_code()', 'write_listed',
   'Makes and returns the caller''s own feedback member code for the review screen; no content, no event. Feedback must work while suspended or at the gate, so no admit.');
