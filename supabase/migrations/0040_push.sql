-- 0040 push delivery (K71): the push queue, tickets and receipts.
--
-- Every inbox row notifications.deliver makes, or folds a newer event into,
-- is queued for push when its recipient has a device token. A sender on the
-- server (the send-push Edge Function) claims the queue (api.push_claim),
-- reports what it sent, handed back, the tickets it got and the tokens found
-- dead (api.push_done), and later reads the tickets whose receipts are due
-- (api.push_receipts_due) and records the receipts (api.record_receipts),
-- which removes tokens of devices that are no longer registered.
--
-- Only ids, tokens and ticket ids are stored: no push text.
--
-- Account deletion: api.drop_push_tokens forgets an account's devices for an
-- account.deletion_requested event, and a purge cascades from
-- identity.accounts. A claim also skips any recipient who may not take part
-- (suspended, deletion pending) or has the type off now, a push from someone
-- the recipient has since blocked or muted (or who blocked them), and one
-- older than push_max_age_minutes.
--
-- pg_cron runs notifications.push_tick() each minute, which calls send-push,
-- so pushes handed back and receipts that come due go out without new
-- traffic.

insert into kernel.config (key, value) values
  -- Pushes taken in one claim, and how long a claim holds them.
  ('notifications.push_batch', '200'),
  ('notifications.push_lease_seconds', '120'),
  -- Expo asks senders to wait about 15 minutes before reading receipts, and
  -- keeps them for a day.
  ('notifications.push_receipt_delay_seconds', '900'),
  ('notifications.push_ticket_keep_hours', '24'),
  -- A push not sent within this time is dropped (the inbox keeps the row).
  -- Placeholder until Logan decides.
  ('notifications.push_max_age_minutes', '60')
on conflict (key) do nothing;

-- A notification waiting to be pushed: one row however often it is folded.
create table notifications.push_queue (
  notification_id uuid primary key
    references notifications.notifications (notification_id) on delete cascade,
  -- Moves on each fold, so a push sent for an older event leaves the newer one queued.
  queued_at timestamptz not null default clock_timestamp(),
  leased_until timestamptz,
  -- The claim holding the lease: a report changes the lease only with it.
  lease_token uuid
);

-- A push Expo accepted, until its receipt is read. Ids and the token only.
create table notifications.push_tickets (
  ticket_id text primary key check (ticket_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  token text not null,
  sent_at timestamptz not null default now(),
  -- Last time push_receipts_due handed it out (Expo had no receipt yet).
  checked_at timestamptz
);
create index push_tickets_sent_at on notifications.push_tickets (sent_at);

alter table notifications.push_queue enable row level security;
alter table notifications.push_tickets enable row level security;
revoke all on notifications.push_queue, notifications.push_tickets from public, anon, authenticated;
grant select, insert, update, delete
  on notifications.push_queue, notifications.push_tickets to service_role;

-- Only Expo push tokens. Rows stored before this check are not validated
-- (send-push reports any it finds as dead); new and changed rows are.
alter table notifications.push_tokens add constraint push_token_format
  check (token ~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$') not valid;

-- Same as 0038, plus the token format, so a bad token is kv:invalid rather
-- than a constraint error.
create or replace function notifications.register_push_token(account uuid, token text, platform text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  clean text := nullif(btrim(register_push_token.token), '');
begin
  perform identity.require_participant(register_push_token.account);
  if clean is null or length(clean) > 512
     or clean !~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$'
     or register_push_token.platform is null
     or register_push_token.platform not in ('ios', 'android') then
    raise exception 'kv:invalid';
  end if;
  insert into notifications.push_tokens as t (token, account_id, platform)
  values (clean, register_push_token.account, register_push_token.platform)
  on conflict on constraint push_tokens_pkey do update
    set account_id = excluded.account_id, platform = excluded.platform, last_seen_at = now();
end
$$;

-- Queue a new or folded row whose recipient has a device. mark_seen changes
-- only seen_at, so it queues nothing.
create function notifications.queue_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select from notifications.push_tokens t
             where t.account_id = new.recipient_account_id) then
    insert into notifications.push_queue (notification_id) values (new.notification_id)
    on conflict (notification_id) do update set queued_at = clock_timestamp();
  end if;
  return null;
end
$$;

create trigger queue_push
after insert or update of created_at on notifications.notifications
for each row execute function notifications.queue_push();

-- Take the queued pushes that are due, leased for push_lease_seconds. Drops
-- rows that will never go: no device, the type off, a recipient who may not
-- take part, an actor now hidden from the recipient (a block either way or a
-- mute, also one made after the inbox row), a join request for a group that
-- is no longer active, or a row queued more than push_max_age_minutes ago.
-- Each row: the recipient's UI language (null when not saved), their tokens,
-- the names the text needs (the actor's name, and the group's for a join
-- request) and the ids the app opens on a tap, with the claim's lease token,
-- which the run sends back with its report.
create function notifications.push_claim()
returns table (
  notification_id uuid, queued_at timestamptz, type text, lang text, tokens text[],
  params jsonb, data jsonb, lease uuid
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  claim_token uuid := gen_random_uuid();
begin
  delete from notifications.push_queue q
  using notifications.notifications n
  where n.notification_id = q.notification_id
    and (not identity.can_participate(n.recipient_account_id)
         or not notifications.is_on(n.recipient_account_id, n.type)
         or not exists (select from notifications.push_tokens t
                        where t.account_id = n.recipient_account_id)
         or graph.hidden_between(actors.actor_of(n.recipient_account_id), n.actor_id) is true
         or (n.subject_type = 'group' and not exists (
               select from groups.groups g
               where g.group_id = n.subject_id and g.state = 'active'))
         or q.queued_at < now() - make_interval(
               mins => kernel.config_int('notifications.push_max_age_minutes', 60)));

  return query
  with due as (
    select q.notification_id
    from notifications.push_queue q
    where q.leased_until is null or q.leased_until < now()
    order by q.queued_at
    limit kernel.config_int('notifications.push_batch', 200)
    for update skip locked
  ),
  taken as (
    update notifications.push_queue q
    set leased_until = now() + make_interval(
        secs => kernel.config_int('notifications.push_lease_seconds', 120)),
      lease_token = claim_token
    from due
    where q.notification_id = due.notification_id
    returning q.notification_id, q.queued_at
  )
  select n.notification_id, taken.queued_at, n.type, a.ui_language,
    array(select t.token from notifications.push_tokens t
          where t.account_id = n.recipient_account_id order by t.token),
    jsonb_strip_nulls(jsonb_build_object(
      'name', (select coalesce(m.display_name, p.name)
               from actors.actors x
               left join actors.member_profiles m on m.actor_id = x.actor_id
               left join actors.pages p on p.actor_id = x.actor_id
               where x.actor_id = n.actor_id and x.status = 'active'),
      'group', case when n.subject_type = 'group' then
        (select g.name from groups.groups g
         where g.group_id = n.subject_id and g.state = 'active') end)),
    jsonb_strip_nulls(jsonb_build_object(
      'notification_id', n.notification_id, 'type', n.type,
      'subject_type', n.subject_type, 'subject_id', n.subject_id, 'actor_id', n.actor_id)),
    claim_token
  from taken
  join notifications.notifications n on n.notification_id = taken.notification_id
  join identity.accounts a on a.account_id = n.recipient_account_id
  order by taken.queued_at;
end
$$;

-- The items of an array field of a report; nothing when the field is not an
-- array.
create function notifications.report_items(report jsonb, field text)
returns setof jsonb
language sql
immutable
set search_path = ''
as $$
  select x from jsonb_array_elements(
    case when jsonb_typeof(report->field) = 'array' then report->field else '[]'::jsonb end) x
$$;

-- What a send-push run did: `sent` [{notification_id, queued_at}] leaves the
-- queue unless folded again since the claim (then it is due again);
-- `release` [notification_id] were claimed but not sent (an outage, Expo
-- asked to slow down, or the run ran out of time), so their lease is dropped
-- and the next run takes them; `tickets` [{ticket_id, token}] wait for their
-- receipts; `dead` [token] are removed. `lease` is the token the claim
-- returned: a lease is dropped only while that claim still holds it, so a
-- run that outlived its lease never frees a row another run has taken since.
-- Malformed entries, and fields that are not arrays, are skipped. Returns how
-- many tokens were removed.
create function notifications.push_done(report jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed integer;
  uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  lease uuid;
begin
  if jsonb_typeof(report) is distinct from 'object' then
    raise exception 'kv:invalid';
  end if;
  if report->>'lease' ~* uuid_re then
    lease := (report->>'lease')::uuid;
  end if;

  with sent as (
    select s.id, s.at from (
      select (x->>'notification_id')::uuid as id,
        case when pg_input_is_valid(x->>'queued_at', 'timestamptz')
          then (x->>'queued_at')::timestamptz end as at
      from notifications.report_items(report, 'sent') x
      where jsonb_typeof(x) = 'object' and x->>'notification_id' ~* uuid_re
        and x->>'queued_at' is not null
    ) s
    where s.at is not null
  ),
  gone as (
    delete from notifications.push_queue q using sent
    where q.notification_id = sent.id and q.queued_at = sent.at
    returning q.notification_id
  )
  update notifications.push_queue q set leased_until = null, lease_token = null
  from sent
  where q.notification_id = sent.id and q.lease_token = lease
    and q.notification_id not in (select g.notification_id from gone g);

  update notifications.push_queue q set leased_until = null, lease_token = null
  where q.lease_token = lease and q.notification_id in (
    select (x #>> '{}')::uuid from notifications.report_items(report, 'release') x
    where jsonb_typeof(x) = 'string' and x #>> '{}' ~* uuid_re);

  insert into notifications.push_tickets (ticket_id, token)
  select x->>'ticket_id', x->>'token'
  from notifications.report_items(report, 'tickets') x
  where jsonb_typeof(x) = 'object' and x->>'ticket_id' ~ '^[A-Za-z0-9_-]{1,128}$'
    and jsonb_typeof(x->'token') = 'string'
  on conflict (ticket_id) do nothing;

  delete from notifications.push_tokens t
  where t.token in (
    select x #>> '{}' from notifications.report_items(report, 'dead') x
    where jsonb_typeof(x) = 'string');
  get diagnostics removed = row_count;
  return removed;
end
$$;

-- Ticket ids whose receipts are due (at most 1000, Expo's limit for one
-- request): those never handed out first, then the longest since the last
-- time, so tickets Expo has no receipt for yet never hold back newer ones.
-- Each one handed out is marked checked. Tickets past
-- push_ticket_keep_hours are dropped: Expo no longer has their receipts.
create function notifications.push_receipts_due()
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  ids text[];
begin
  delete from notifications.push_tickets t
  where t.sent_at < now() - make_interval(
    hours => kernel.config_int('notifications.push_ticket_keep_hours', 24));
  with due as (
    select t.ticket_id from notifications.push_tickets t
    where t.sent_at <= now() - make_interval(
      secs => kernel.config_int('notifications.push_receipt_delay_seconds', 900))
    order by t.checked_at nulls first, t.sent_at, t.ticket_id
    limit 1000
    for update skip locked
  ),
  marked as (
    update notifications.push_tickets t set checked_at = now()
    from due where t.ticket_id = due.ticket_id
    returning t.ticket_id, t.sent_at
  )
  select array(select m.ticket_id from marked m order by m.sent_at, m.ticket_id) into ids;
  return ids;
end
$$;

-- Receipts Expo gave, [{ticket_id, status, error}]: each ticket is done, and
-- a device Expo calls not registered loses its token. Returns how many
-- tokens were removed.
create function notifications.record_receipts(receipts jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed integer;
begin
  if jsonb_typeof(receipts) is distinct from 'array' then
    raise exception 'kv:invalid';
  end if;
  with r as (
    select x->>'ticket_id' as ticket_id, x->>'error' as error
    from jsonb_array_elements(receipts) x
  ),
  done as (
    delete from notifications.push_tickets t using r
    where t.ticket_id = r.ticket_id
    returning t.token, r.error
  )
  delete from notifications.push_tokens k
  where k.token in (select d.token from done d where d.error = 'DeviceNotRegistered');
  get diagnostics removed = row_count;
  return removed;
end
$$;

-- account.deletion_requested: the account's devices are forgotten (a
-- cancelled deletion does not bring them back; the app registers again).
-- Any other event changes nothing. Returns how many tokens were removed.
create function notifications.drop_push_tokens(event_id bigint)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  ev kernel.domain_events;
  removed integer;
begin
  select e.* into ev from kernel.domain_events e where e.id = drop_push_tokens.event_id;
  if ev.id is null or ev.event_type <> 'account.deletion_requested' then
    return 0;
  end if;
  delete from notifications.push_tokens t
  where t.account_id = (ev.payload->>'account_id')::uuid;
  get diagnostics removed = row_count;
  return removed;
end
$$;

-- Calls send-push with the cron secret each minute, like kernel.dispatch_tick.
-- Does nothing until kv_functions_url and kv_cron_secret are in Vault. A run
-- may take about half a minute (receipts and a few Expo requests).
create function notifications.push_tick()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  base_url text;
  secret text;
begin
  if to_regclass('vault.decrypted_secrets') is null or not exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'net' and p.proname = 'http_post'
  ) then
    return null;
  end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1'
    into base_url using 'kv_functions_url';
  execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1'
    into secret using 'kv_cron_secret';
  if base_url is null or secret is null then
    return null;
  end if;
  return net.http_post(
    url := rtrim(base_url, '/') || '/send-push',
    body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-kv-cron-secret', secret),
    timeout_milliseconds := 60000
  );
end
$$;

do $$
begin
  if exists (
    select from pg_catalog.pg_proc p join pg_catalog.pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'cron' and p.proname = 'schedule'
  ) then
    perform cron.schedule('kv-send-push', '* * * * *', 'select notifications.push_tick()');
  end if;
end
$$;

revoke execute on function
  notifications.report_items(jsonb, text),
  notifications.queue_push(), notifications.push_claim(), notifications.push_done(jsonb),
  notifications.push_receipts_due(), notifications.record_receipts(jsonb),
  notifications.drop_push_tokens(bigint), notifications.push_tick()
from public, anon, authenticated;
grant execute on function
  notifications.push_claim(), notifications.push_done(jsonb),
  notifications.push_receipts_due(), notifications.record_receipts(jsonb),
  notifications.drop_push_tokens(bigint), notifications.push_tick()
to service_role;

-- api: server only, for send-push and the dispatcher ---------------------------------

create function api.push_claim()
returns table (
  notification_id uuid, queued_at timestamptz, type text, lang text, tokens text[],
  params jsonb, data jsonb, lease uuid
)
language sql
set search_path = ''
as $$ select * from notifications.push_claim() $$;

create function api.push_done(report jsonb)
returns integer
language sql
set search_path = ''
as $$ select notifications.push_done(push_done.report) $$;

create function api.push_receipts_due()
returns text[]
language sql
set search_path = ''
as $$ select notifications.push_receipts_due() $$;

create function api.record_receipts(receipts jsonb)
returns integer
language sql
set search_path = ''
as $$ select notifications.record_receipts(record_receipts.receipts) $$;

create function api.drop_push_tokens(event_id bigint)
returns integer
language sql
set search_path = ''
as $$ select notifications.drop_push_tokens(drop_push_tokens.event_id) $$;

revoke execute on function
  api.push_claim(), api.push_done(jsonb), api.push_receipts_due(),
  api.record_receipts(jsonb), api.drop_push_tokens(bigint)
from public, anon, authenticated;
grant execute on function
  api.push_claim(), api.push_done(jsonb), api.push_receipts_due(),
  api.record_receipts(jsonb), api.drop_push_tokens(bigint)
to service_role;
