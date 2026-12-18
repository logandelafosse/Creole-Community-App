-- 0056 admin: the word filter and new rules versions (K92, US-60).
--
-- * api.update_word_filter(patch) changes the word filter. The patch is an
--   object with any of `block` and `hold` (terms to put on that list; a term
--   on the other list moves) and `remove` (terms to take off), each an array
--   of up to 100 strings. Terms are stored normalized (kernel.normalize),
--   1 to 60 characters; a term named twice in one patch is refused. Returns
--   how many terms changed. A term's version goes up each time it moves.
--   Admins only. It takes effect on the next write: moderation.admit reads
--   the table each time.
-- * api.list_word_filter() reads the terms, by list then term. Admins only.
-- * api.publish_rules now passes moderation.admit('moderate') first and
--   logs the publication; the rest (version numbering, the re-accept flow
--   through identity.current_rules_version) is as in 0008. It is now a thin
--   wrapper over moderation.publish_rules, and identity.store_rules_version
--   stores the text.
-- * Both are logged in moderation.actions at global scope with the new
--   subject type `community`: one fixed id (all zeros) stands for the
--   community's own settings. It cannot be reported (no snapshot), hidden or
--   acted on (no scope), and has no owner account. Actions:
--   update_word_filter (note: what changed, by patch key, e.g.
--   "block: a, b; remove: c"; filter terms are admin-entered settings, not
--   member content) and publish_rules (note: "version N").
-- * Events, ids and counts only: word_filter.updated {action_id, changed};
--   rules.published {version, action_id}.
-- * Neither passes a body to admit: the filter must not refuse its own
--   terms, and the rules text is the admins' own.

-- The community as a log subject ---------------------------------------------------

create function moderation.community_snapshot(subject_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select null::jsonb
$$;

create function moderation.community_set_hidden(subject_id uuid, hidden boolean)
returns void
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'kv:invalid';
end
$$;

create function moderation.community_scope(subject_id uuid)
returns table (scope_kind text, scope_id uuid)
language sql
stable
set search_path = ''
as $$
  select null::text, null::uuid where false
$$;

create function moderation.community_owner(subject_id uuid)
returns uuid
language sql
stable
set search_path = ''
as $$
  select null::uuid
$$;

insert into moderation.subject_types (type, snapshot_fn, set_hidden_fn, scope_fn, owner_fn)
values ('community',
        'moderation.community_snapshot(uuid)',
        'moderation.community_set_hidden(uuid,boolean)',
        'moderation.community_scope(uuid)',
        'moderation.community_owner(uuid)');

-- The word filter ------------------------------------------------------------------------

-- The normalized terms under `key` in `patch`, or kv:invalid.
create function moderation.patch_terms(patch jsonb, key text)
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  items jsonb := patch -> patch_terms.key;
  out text[] := '{}';
  item jsonb;
  t text;
begin
  if items is null then
    return out;
  end if;
  if jsonb_typeof(items) <> 'array' or jsonb_array_length(items) > 100 then
    raise exception 'kv:invalid';
  end if;
  for item in select * from jsonb_array_elements(items) loop
    if jsonb_typeof(item) <> 'string' then
      raise exception 'kv:invalid';
    end if;
    t := kernel.normalize(item #>> '{}');
    if t is null or length(t) > 60 or t = any (out) then
      raise exception 'kv:invalid';
    end if;
    out := out || t;
  end loop;
  return out;
end
$$;

create function moderation.update_word_filter(account uuid, patch jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  p jsonb := update_word_filter.patch;
  lists jsonb := '{}';
  block_terms text[];
  hold_terms text[];
  remove_terms text[];
  done text[] := '{}';
  changed text[];
  total integer := 0;
  logged bigint;
  l text;
begin
  perform moderation.require(moderation.admit('moderate'));
  if not identity.has_role(update_word_filter.account, 'admin') then
    raise exception 'kv:forbidden';
  end if;
  if p is null or jsonb_typeof(p) <> 'object' or exists (
       select from jsonb_object_keys(p) k where k <> all (array['block', 'hold', 'remove'])) then
    raise exception 'kv:invalid';
  end if;
  block_terms := moderation.patch_terms(p, 'block');
  hold_terms := moderation.patch_terms(p, 'hold');
  remove_terms := moderation.patch_terms(p, 'remove');
  if block_terms && hold_terms or block_terms && remove_terms or hold_terms && remove_terms then
    raise exception 'kv:invalid';
  end if;

  -- One editor at a time, so two patches apply one after the other.
  lock table moderation.word_filter in share row exclusive mode;

  foreach l in array array['block', 'hold'] loop
    with wanted as (
      select unnest(case l when 'block' then block_terms else hold_terms end) as term
    ),
    upserted as (
      insert into moderation.word_filter as w (term, list)
      select term, l from wanted
      on conflict (term) do update set list = excluded.list, version = w.version + 1
      where w.list <> excluded.list
      returning w.term
    )
    select coalesce(array_agg(term order by term), '{}') into changed from upserted;
    if cardinality(changed) > 0 then
      done := done || (l || ': ' || array_to_string(changed, ', '));
      total := total + cardinality(changed);
    end if;
  end loop;

  with gone as (
    delete from moderation.word_filter w where w.term = any (remove_terms) returning w.term
  )
  select coalesce(array_agg(term order by term), '{}') into changed from gone;
  if cardinality(changed) > 0 then
    done := done || ('remove: ' || array_to_string(changed, ', '));
    total := total + cardinality(changed);
  end if;

  if total = 0 then
    return 0;
  end if;
  logged := moderation.log_action(update_word_filter.account, 'global', null,
    'update_word_filter', 'community', '00000000-0000-0000-0000-000000000000',
    left(array_to_string(done, '; '), 1000));
  perform kernel.emit('word_filter.updated',
    jsonb_build_object('action_id', logged, 'changed', total));
  return total;
end
$$;

create function moderation.list_word_filter(account uuid)
returns table (term text, list text, version integer, created_at timestamptz)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not identity.has_role(list_word_filter.account, 'admin') then
    raise exception 'kv:forbidden';
  end if;
  return query
  select w.term, w.list, w.version, w.created_at
  from moderation.word_filter w
  order by w.list, w.term;
end
$$;

-- Rules versions ------------------------------------------------------------------------------

-- Stores the next rules version and returns its number (as in 0008).
-- Callers check the admin role first.
create function identity.store_rules_version(by uuid, body_en text, body_fr text, body_lou text)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  next_version integer;
begin
  if store_rules_version.body_en is null or btrim(store_rules_version.body_en) = '' then
    raise exception 'kv:invalid';
  end if;
  -- One publisher at a time, so two admins cannot take the same number.
  lock table identity.rules_versions in exclusive mode;
  select coalesce(max(r.version), 0) + 1 into next_version from identity.rules_versions r;
  insert into identity.rules_versions (version, body_en, body_fr, body_lou, published_by)
  values (
    next_version,
    store_rules_version.body_en,
    nullif(btrim(store_rules_version.body_fr), ''),
    nullif(btrim(store_rules_version.body_lou), ''),
    store_rules_version.by
  );
  return next_version;
end
$$;

create function moderation.publish_rules(
  account uuid, body_en text, body_fr text default null, body_lou text default null
)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  published integer;
  logged bigint;
begin
  perform moderation.require(moderation.admit('moderate'));
  if not identity.has_role(publish_rules.account, 'admin') then
    raise exception 'kv:forbidden';
  end if;
  published := identity.store_rules_version(publish_rules.account, publish_rules.body_en,
    publish_rules.body_fr, publish_rules.body_lou);
  logged := moderation.log_action(publish_rules.account, 'global', null, 'publish_rules',
    'community', '00000000-0000-0000-0000-000000000000', 'version ' || published);
  perform kernel.emit('rules.published',
    jsonb_build_object('version', published, 'action_id', logged));
  return published;
end
$$;

revoke execute on function
  moderation.community_snapshot(uuid), moderation.community_set_hidden(uuid, boolean),
  moderation.community_scope(uuid), moderation.community_owner(uuid),
  moderation.patch_terms(jsonb, text), moderation.update_word_filter(uuid, jsonb),
  moderation.list_word_filter(uuid), moderation.publish_rules(uuid, text, text, text),
  identity.store_rules_version(uuid, text, text, text)
from public, anon, authenticated;

-- api ------------------------------------------------------------------------------------------

create function api.update_word_filter(patch jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return moderation.update_word_filter(auth.uid(), update_word_filter.patch);
end
$$;

create function api.list_word_filter()
returns table (term text, list text, version integer, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return query select * from moderation.list_word_filter(auth.uid());
end
$$;

create or replace function api.publish_rules(body_en text, body_fr text default null, body_lou text default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'kv:unauthenticated';
  end if;
  return moderation.publish_rules(auth.uid(), publish_rules.body_en, publish_rules.body_fr,
    publish_rules.body_lou);
end
$$;

insert into kernel.write_rpcs (object) values
  ('moderation.publish_rules(uuid,text,text,text)'),
  ('api.publish_rules(text,text,text)');

revoke execute on function api.update_word_filter(jsonb), api.list_word_filter() from public, anon;
grant execute on function api.update_word_filter(jsonb), api.list_word_filter() to authenticated;
