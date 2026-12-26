-- 0112 the people who decide a case can open the photos in its evidence.
--
-- A case names the photos of the reported or held post, or the profile photo, in its
-- evidence. Whoever may open the case (api.get_case) can now read those photos in the
-- `posts` bucket, whatever became of the post: held, hidden, or in a private group they
-- aren't in. It ends with the case: with the role, with the evidence, and not for the
-- account the case is about. No one else reads more than before.
--
-- The photos of an open case also count as in use, so media-cleanup keeps a reported
-- profile photo that its member replaced until the case is closed. A deleted post's
-- photos keep their longer rule (0076).
--
-- Security summary: one Storage read policy (kv_posts_select_case) and its helper
-- moderation.may_see_case_photo (security definer, search_path pinned, executable by
-- authenticated only, answers only for auth.uid(), and only yes or no); one view with no
-- grants, read by media.orphans and media.purge_account.

-- The photos a snapshot names: a post's, or a profile's.
create function moderation.snapshot_photos(snapshot jsonb)
returns uuid[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(x.id::uuid), '{}')
  from (
    select jsonb_array_elements_text(
      case when jsonb_typeof(snapshot_photos.snapshot -> 'photo_media_ids') = 'array'
           then snapshot_photos.snapshot -> 'photo_media_ids' else '[]' end)
    union
    select snapshot_photos.snapshot ->> 'avatar_media_id'
  ) x (id)
  where x.id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
$$;

-- A column, so that it can be indexed and media.purge_account can empty it.
alter table moderation.evidence add column photo_media_ids uuid[] not null default '{}';
update moderation.evidence e set photo_media_ids = moderation.snapshot_photos(e.snapshot);
create index evidence_photos on moderation.evidence using gin (photo_media_ids);

-- As in 0094, plus the photos.
create or replace function moderation.evidence_account()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.subject_account_id := (
    select moderation.subject_owner(c.subject_type, c.subject_id)
    from moderation.cases c where c.case_id = new.case_id);
  new.photo_media_ids := moderation.snapshot_photos(new.snapshot);
  return new;
end
$$;

-- Kept while a case is open --------------------------------------------------------------

-- One table and a plain column, so media.purge_account can update it.
create view moderation.open_case_photos as
  select e.photo_media_ids
  from moderation.evidence e
  where exists (
    select from moderation.cases c where c.case_id = e.case_id and c.state = 'open');
revoke all on moderation.open_case_photos from public, anon, authenticated;

insert into media.referrers values ('moderation', 'open_case_photos', 'photo_media_ids');

-- Who may open a case, and its photos ----------------------------------------------------

create function moderation.may_open_case(account uuid, c moderation.cases)
returns boolean
language sql
stable
set search_path = ''
as $$
  select moderation.has_authority(may_open_case.account, c.scope_kind, c.scope_id)
    and moderation.subject_owner(c.subject_type, c.subject_id)
        is distinct from may_open_case.account
$$;

-- As in 0052, asking may_open_case.
create or replace function moderation.get_case(account uuid, "case" uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  c moderation.cases;
  named boolean;
begin
  perform identity.require_participant(get_case.account);
  select * into c from moderation.cases x where x.case_id = get_case."case";
  if c.case_id is null then
    raise exception 'kv:not_found';
  end if;
  if not moderation.may_open_case(get_case.account, c) then
    raise exception 'kv:forbidden';
  end if;
  named := moderation.global_authority(get_case.account, null);

  return jsonb_build_object(
    'case_id', c.case_id, 'subject_type', c.subject_type, 'subject_id', c.subject_id,
    'scope_kind', c.scope_kind, 'scope_id', c.scope_id, 'state', c.state,
    'opened_at', c.opened_at, 'closed_at', c.closed_at,
    'evidence', coalesce((
      select jsonb_agg(jsonb_build_object('snapshot', e.snapshot, 'taken_at', e.taken_at)
                       order by e.taken_at, e.evidence_id)
      from moderation.evidence e where e.case_id = c.case_id), '[]'),
    'reports', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'reason', r.reason, 'note', r.note, 'created_at', r.created_at,
               'reporter_actor_id', case when named then actors.actor_of(r.reporter_account_id) end))
             order by r.created_at, r.report_id)
      from moderation.reports r where r.case_id = c.case_id), '[]'),
    'actions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'action_id', a.action_id, 'action', a.action, 'note', a.note,
               'case_id', a.case_id, 'scope_kind', a.scope_kind, 'created_at', a.created_at,
               'by_actor_id', actors.actor_of(a.actor_account_id))
             order by a.created_at, a.action_id)
      from moderation.actions a
      where a.subject_type = c.subject_type and a.subject_id = c.subject_id), '[]'));
end
$$;

-- True when the caller may open a case whose evidence names this photo. A definer so the
-- index finds the evidence first, as content.post_photo_visible does (0074).
create function moderation.may_see_case_photo(media uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
set enable_seqscan = off
as $$
  select exists (
    select from moderation.evidence e
    join moderation.cases c on c.case_id = e.case_id
    where e.photo_media_ids @> array[may_see_case_photo.media]
      and moderation.may_open_case(auth.uid(), c))
$$;

revoke all on function moderation.snapshot_photos(jsonb),
  moderation.may_open_case(uuid, moderation.cases),
  moderation.may_see_case_photo(uuid) from public, anon, authenticated;
grant execute on function moderation.may_see_case_photo(uuid) to authenticated;

do $$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  -- Beside kv_posts_select (0074), with its rule for names.
  execute $p$
    create policy kv_posts_select_case on storage.objects
      for select to authenticated
      using (
        bucket_id = 'posts'
        and (select identity.can_participate((select auth.uid())))
        and moderation.may_see_case_photo(
          case when (storage.foldername(name))[2]
                    ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               then (storage.foldername(name))[2]::uuid end)
      )
  $p$;
end
$$;
