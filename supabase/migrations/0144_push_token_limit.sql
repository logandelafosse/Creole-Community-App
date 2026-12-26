-- 0144 push token limit: an account keeps the push tokens of its ten most recent devices.
--
-- A token was removed only at sign-out, at a deletion request, or when Expo called the
-- device gone, so an account could gather any number of them, and each of its notifications
-- was sent to every one.
--
--   notifications.max_devices     10. api.register_push_token drops the account's tokens
--                                 past that, the ones seen longest ago first. The app
--                                 registers its token again each time it starts, so a
--                                 device in use comes back by itself.
--   push_token.moved              A token names one device, and goes with whoever signed in
--                                 there last, as before. When it leaves another account, an
--                                 event now says so: the two account ids and the platform,
--                                 never the token.
--
-- Grants stay. The accounts already past the limit are cut to it once, below.

insert into kernel.config (key, value) values
  ('notifications.max_devices', '10')
on conflict (key) do nothing;

-- As 0040 left it, with the limit and the event.
create or replace function notifications.register_push_token(account uuid, token text, platform text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  clean text := nullif(btrim(register_push_token.token), '');
  owner uuid;
begin
  perform identity.require_participant(register_push_token.account);
  if clean is null or length(clean) > 512
     or clean !~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$'
     or register_push_token.platform is null
     or register_push_token.platform not in ('ios', 'android') then
    raise exception 'kv:invalid';
  end if;

  -- One registration per account at a time, so two at once can't both count nine others.
  perform from identity.accounts a where a.account_id = register_push_token.account
  for no key update;

  select t.account_id into owner from notifications.push_tokens t where t.token = clean for update;
  insert into notifications.push_tokens as t (token, account_id, platform)
  values (clean, register_push_token.account, register_push_token.platform)
  on conflict on constraint push_tokens_pkey do update
    set account_id = excluded.account_id, platform = excluded.platform, last_seen_at = now();

  if owner is distinct from register_push_token.account and owner is not null then
    perform kernel.emit('push_token.moved', jsonb_build_object(
      'from_account_id', owner, 'to_account_id', register_push_token.account,
      'platform', register_push_token.platform));
  end if;

  delete from notifications.push_tokens t
  where t.account_id = register_push_token.account and t.token <> clean
    and t.token not in (
      select k.token from notifications.push_tokens k
      where k.account_id = register_push_token.account and k.token <> clean
      order by k.last_seen_at desc, k.token
      limit greatest(1, kernel.config_int('notifications.max_devices', 10)) - 1);
end
$$;

delete from notifications.push_tokens t
using (
  select k.token, row_number() over (partition by k.account_id order by k.last_seen_at desc, k.token) as n
  from notifications.push_tokens k) old
where old.token = t.token and old.n > 10;
