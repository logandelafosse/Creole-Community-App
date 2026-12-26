-- 0146 Apple sign-ups: a sign-up that is cleaned up tells Apple when it holds an Apple token.
--
-- identity.cleanup_pending deletes accounts that waited too long for an invite code, and
-- turned-down ones, straight from auth.users. An account made with Sign in with Apple may
-- hold a refresh token (0064), and deleting it that way left the app listed under the
-- person's Apple ID. The delete-account function is what revokes that token (App Store
-- guideline 5.1.1(v)), and it takes accounts that wait for their deletion.
--
-- So an account with a stored token now goes to it: the clean-up moves the account to
-- deletion_pending with a purge time of now, which can't be cancelled, and ends its
-- sessions. The next daily purge revokes the token, then erases the account, with the
-- retries and the health check every other deletion has. Accounts without a token are
-- deleted as before.
--
-- Returns the accounts deleted, as before; the run's record also counts those handed over.
-- Grants stay.
create or replace function identity.cleanup_pending()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  run_id bigint := kernel.start_job('identity_cleanup_pending');
  stale uuid[];
  handed uuid[];
  gone uuid[];
begin
  -- Locked, so nobody gets in with a code between this look and what follows.
  stale := array(
    select a.account_id from identity.accounts a
    where (a.access_state = 'pending_invite'
           and a.state_changed_at < now() - make_interval(
             days => kernel.config_int('identity.pending_invite_days', 7)))
       or (a.access_state = 'pending_approval'
           and a.purge_at is not null and a.purge_at <= now())
    for update);

  handed := array(select t.account_id from identity.apple_tokens t where t.account_id = any (stale));
  perform identity.advance(h, 'request_deletion') from unnest(handed) as h;
  update identity.accounts a set purge_at = now() where a.account_id = any (handed);
  perform identity.end_sessions(h) from unnest(handed) as h;

  gone := array(select s from unnest(stale) s where s <> all (handed));
  delete from auth.users u where u.id = any (gone);

  perform kernel.emit('account.purged', jsonb_build_object('account_id', g))
  from unnest(gone) as g;

  perform kernel.finish_job(run_id, 'ok', jsonb_build_object(
    'purged', cardinality(gone), 'handed_over', cardinality(handed)));
  return cardinality(gone);
end
$$;
