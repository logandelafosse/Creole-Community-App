-- 0150 a create call that is sent again is answered with the first result.
--
-- On a weak connection the answer to a call can be lost after the database did the work, and
-- the app then sends it again. api.create_post, api.add_comment, api.send, api.create_event
-- and api.create_group take an optional `key`, a uuid made on the device, as send-feedback
-- does for feedback (0079):
--
-- * The same account, call and key again answers what the first one answered. It writes
--   nothing: no row, no event, so no notice, and nothing counts against a limit. It is
--   answered before moderation.admit, so also when the account is suspended or out of sends
--   by then: the first one went through.
-- * The same key with other values is refused with kv:repeat_differs, so a key can't answer
--   for something else. The app makes a new key when what it sends changes.
-- * Only a call that went through is kept. One that was refused leaves no row, so sending it
--   again tries again.
-- * Two with the same key at once: the second waits on the row of the first, then answers its
--   result (or does the work, when the first was refused).
-- * A call without a key works as before, so an app from before this change does too. Each
--   signature is replaced, not added to: PostgREST can't choose between two that match.
--
-- The module functions don't change; the wrappers in api ask kernel around them.
--
-- kernel.request_keys holds an account id, the call, the key, a hash of the values (salted
-- with the key) and the result, which is ids and states: never text. ops.prune_tick (0070,
-- cron kv-ops-prune, watched by job_ops_prune) deletes rows after
-- kernel.request_keys_keep_days, and kernel.forget those of an account that is erased.
--
-- Security summary: one new table (RLS on, no policy, no grant); new functions run by nobody
-- but the owner; the five wrappers keep their grants (authenticated and service_role).

insert into kernel.config (key, value) values
  ('kernel.request_keys_keep_days', '7')
on conflict (key) do nothing;

create table kernel.request_keys (
  account_id uuid not null, -- kernel knows no accounts table, so no foreign key
  action text not null,
  key uuid not null,
  input_hash bytea not null,
  -- Null only inside the transaction that does the work.
  result jsonb,
  created_at timestamptz not null default now(),
  primary key (account_id, action, key)
);
alter table kernel.request_keys enable row level security;

-- The result of this account's first `action` with this key, or null when this is the first
-- (or there is no key): then do the work and hand its result to kernel.keep_result, in the
-- same transaction.
create function kernel.first_result(account uuid, action text, key uuid, input jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  hash bytea := sha256(convert_to(first_result.key::text || first_result.input::text, 'UTF8'));
  kept kernel.request_keys;
begin
  if first_result.key is null then
    return null;
  end if;
  -- One that is still running holds this row: the insert waits for it to commit or roll back.
  insert into kernel.request_keys as r (account_id, action, key, input_hash)
  values (first_result.account, first_result.action, first_result.key, hash)
  on conflict on constraint request_keys_pkey do update set input_hash = r.input_hash
  returning r.* into kept;
  if kept.input_hash <> hash then
    raise exception 'kv:repeat_differs';
  end if;
  return kept.result;
end
$$;

create function kernel.keep_result(account uuid, action text, key uuid, result jsonb)
returns void
language sql
set search_path = ''
as $$
  update kernel.request_keys r set result = keep_result.result
  where r.account_id = keep_result.account and r.action = keep_result.action
    and r.key = keep_result.key
$$;

create function kernel.prune_request_keys()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  removed bigint;
begin
  delete from kernel.request_keys r
  where r.created_at < now() - make_interval(
    days => greatest(1, kernel.config_int('kernel.request_keys_keep_days', 7)));
  get diagnostics removed = row_count;
  return removed;
end
$$;

-- As 0059 left it, with the account's keys.
create or replace function kernel.forget(id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  quoted text := '"' || forget.id::text || '"';
begin
  update kernel.domain_events e
  set payload = replace(e.payload::text, quoted, '"00000000-0000-0000-0000-000000000000"')::jsonb
  where e.payload::text like '%' || quoted || '%';
  update kernel.config c set updated_by = null where c.updated_by = forget.id;
  delete from kernel.request_keys r where r.account_id = forget.id;
end
$$;

-- As 0089 left it, with the keys of recent calls.
create or replace function ops.prune_tick()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  keep_days integer := greatest(7, kernel.config_int('ops.job_runs_keep_days', 90));
  keep_months integer := greatest(2, kernel.config_int('ops.sli_daily_keep_months', 13));
  today date := (now() at time zone
    identity.config_text('identity.day_time_zone', 'America/Chicago'))::date;
  runs bigint;
  days bigint;
  events bigint;
  keys bigint;
  run_id bigint;
begin
  delete from kernel.job_runs r where r.started_at < now() - make_interval(days => keep_days);
  get diagnostics runs = row_count;
  delete from ops.sli_daily d where d.day < (today - make_interval(months => keep_months))::date;
  get diagnostics days = row_count;
  events := kernel.prune_events();
  keys := kernel.prune_request_keys();
  run_id := kernel.start_job('ops_prune');
  perform kernel.finish_job(run_id, 'ok', jsonb_build_object(
    'job_runs_deleted', runs, 'sli_daily_deleted', days,
    'events_deleted', events, 'request_keys_deleted', keys,
    'job_runs_keep_days', keep_days, 'sli_daily_keep_months', keep_months));
  return run_id;
end
$$;

revoke execute on function
  kernel.first_result(uuid, text, uuid, jsonb), kernel.keep_result(uuid, text, uuid, jsonb),
  kernel.prune_request_keys()
from public, anon, authenticated, service_role;

-- api -------------------------------------------------------------------------------------

drop function api.create_post(uuid, text, text, uuid[], text, uuid);
drop function api.add_comment(uuid, text, uuid);
drop function api.send(uuid, text);
drop function api.create_event(jsonb);
drop function api.create_group(text, text, uuid, text, text);

delete from kernel.write_rpcs w where w.object in (
  'api.add_comment(uuid,text,uuid)', 'api.send(uuid,text)',
  'api.create_group(text,text,uuid,text,text)');
insert into kernel.write_rpcs (object) values
  ('api.add_comment(uuid,text,uuid,uuid)'),
  ('api.send(uuid,text,uuid)'),
  ('api.create_group(text,text,uuid,text,text,uuid)')
on conflict do nothing;

create function api.create_post(
  acting_as uuid, content_language text, text text default null, photo_ids uuid[] default null,
  link text default null, "group" uuid default null, key uuid default null
)
returns table (post_id uuid, state text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  done jsonb;
begin
  if me is null then
    raise exception 'kv:unauthenticated';
  end if;
  done := kernel.first_result(me, 'create_post', create_post.key, jsonb_build_array(
    create_post.acting_as, create_post.content_language, create_post.text,
    create_post.photo_ids, create_post.link, create_post."group"));
  if done is null then
    select to_jsonb(r) into done from content.create_post(
      me, create_post.acting_as, create_post.content_language, create_post.text,
      create_post.photo_ids, create_post.link, create_post."group") r;
    perform kernel.keep_result(me, 'create_post', create_post.key, done);
  end if;
  return query
    select x.post_id, x.state, x.reason
    from jsonb_to_record(done) x (post_id uuid, state text, reason text);
end
$$;

create function api.add_comment(post uuid, text text, acting_as uuid, key uuid default null)
returns table (comment_id uuid, state text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  done jsonb;
begin
  if me is null then
    raise exception 'kv:unauthenticated';
  end if;
  done := kernel.first_result(me, 'add_comment', add_comment.key, jsonb_build_array(
    add_comment.post, add_comment.text, add_comment.acting_as));
  if done is null then
    select to_jsonb(r) into done from content.add_comment(
      me, add_comment.acting_as, add_comment.post, add_comment.text) r;
    perform kernel.keep_result(me, 'add_comment', add_comment.key, done);
  end if;
  return query
    select x.comment_id, x.state, x.reason
    from jsonb_to_record(done) x (comment_id uuid, state text, reason text);
end
$$;

create function api.send(conversation uuid, text text, key uuid default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  done jsonb;
begin
  if me is null then
    raise exception 'kv:unauthenticated';
  end if;
  done := kernel.first_result(me, 'send', send.key,
    jsonb_build_array(send.conversation, send.text));
  if done is null then
    done := to_jsonb(messaging.send(me, send.conversation, send.text));
    perform kernel.keep_result(me, 'send', send.key, done);
  end if;
  return (done #>> '{}')::uuid;
end
$$;

create function api.create_event(input jsonb, key uuid default null)
returns table (event_id uuid, post_id uuid, state text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  done jsonb;
begin
  if me is null then
    raise exception 'kv:unauthenticated';
  end if;
  done := kernel.first_result(me, 'create_event', create_event.key,
    jsonb_build_array(create_event.input));
  if done is null then
    select to_jsonb(r) into done from events.create_event(me, create_event.input) r;
    perform kernel.keep_result(me, 'create_event', create_event.key, done);
  end if;
  return query
    select x.event_id, x.post_id, x.state, x.reason
    from jsonb_to_record(done) x (event_id uuid, post_id uuid, state text, reason text);
end
$$;

create function api.create_group(
  name text, description text default null, photo uuid default null,
  visibility text default 'public', join_policy text default 'open', key uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  done jsonb;
begin
  if me is null then
    raise exception 'kv:unauthenticated';
  end if;
  done := kernel.first_result(me, 'create_group', create_group.key, jsonb_build_array(
    create_group.name, create_group.description, create_group.photo, create_group.visibility,
    create_group.join_policy));
  if done is null then
    done := to_jsonb(groups.create_group(
      me, create_group.name, create_group.description, create_group.photo,
      create_group.visibility, create_group.join_policy));
    perform kernel.keep_result(me, 'create_group', create_group.key, done);
  end if;
  return (done #>> '{}')::uuid;
end
$$;

revoke execute on function
  api.create_post(uuid, text, text, uuid[], text, uuid, uuid),
  api.add_comment(uuid, text, uuid, uuid), api.send(uuid, text, uuid),
  api.create_event(jsonb, uuid), api.create_group(text, text, uuid, text, text, uuid)
from public, anon, authenticated;
grant execute on function
  api.create_post(uuid, text, text, uuid[], text, uuid, uuid),
  api.add_comment(uuid, text, uuid, uuid), api.send(uuid, text, uuid),
  api.create_event(jsonb, uuid), api.create_group(text, text, uuid, text, text, uuid)
to authenticated, service_role;
