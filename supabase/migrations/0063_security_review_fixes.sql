-- 0063 security review fixes (K102, docs/security/review-2026-12.md).
--
-- 1. Claim proof is read by staff who may take part. kv_claims_select (0011) let any account holding the moderator or admin role
-- read claim proof from Storage, even while that account was suspended, at
-- the gate or waiting for deletion. api.media_view already asks
-- identity.can_participate of every reader; the Storage policy now asks the
-- same, for the owner too. Uploads (kv_media_insert_own) already require it.
--
-- Storage exists on Supabase (hosted, local stack); the bare database image
-- skips this, as 0011 does.
-- 2. Admin RPCs refuse an admin whose account is not active (suspended, at the
-- gate, or waiting for deletion). identity.require_admin checked the role
-- only, so such an account could still read pending sign-ups with their email
-- addresses, make invite codes, approve accounts or change the sign-up mode.
-- Moderation already asks identity.require_participant of its staff.
-- 3. The word filter is read only by an admin who may take part.
-- moderation.list_word_filter (0056) checked the role only; it now asks
-- identity.require_participant first, as update_word_filter does through
-- moderation.admit. Its grants (none beyond the owner) are unchanged.

do $$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  execute 'drop policy if exists kv_claims_select on storage.objects';
  execute $p$
    create policy kv_claims_select on storage.objects
      for select to authenticated
      using (
        bucket_id = 'claims'
        and (select identity.can_participate((select auth.uid())))
        and (
          (storage.foldername(name))[1] = (select auth.uid())::text
          or (select identity.has_role((select auth.uid()), 'moderator'))
          or (select identity.has_role((select auth.uid()), 'admin'))
        )
      )
  $p$;
end
$$;

create or replace function identity.require_admin()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then
    raise exception 'kv:unauthenticated';
  end if;
  if not identity.has_role(caller, 'admin') then
    raise exception 'kv:forbidden';
  end if;
  if not exists (select from identity.accounts a
                 where a.account_id = caller and a.access_state = 'active') then
    raise exception 'kv:not_active';
  end if;
  return caller;
end
$$;

create or replace function moderation.list_word_filter(account uuid)
returns table (term text, list text, version integer, created_at timestamptz)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform identity.require_participant(list_word_filter.account);
  if not identity.has_role(list_word_filter.account, 'admin') then
    raise exception 'kv:forbidden';
  end if;
  return query
  select w.term, w.list, w.version, w.created_at
  from moderation.word_filter w
  order by w.list, w.term;
end
$$;
