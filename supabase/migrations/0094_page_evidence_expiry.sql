-- 0094 evidence about what a member wrote as a page expires too.
--
-- When a member's account is purged, evidence about them gets tombstoned_at, and
-- moderation.expire_evidence deletes it after moderation.evidence_retention_days (0059).
-- The purge found that evidence by the member's own actor id in the snapshot. A post or
-- comment written as a page names the page there, so its evidence was kept for good.
--
-- Evidence now records the account behind its subject when it is taken. The purge
-- tombstones by it, and clears it, so the account id is gone as before. Moderators don't
-- get it: api.get_case gives only the snapshot, and who runs a page stays private.

alter table moderation.evidence add column subject_account_id uuid;
create index evidence_subject_account on moderation.evidence (subject_account_id)
  where subject_account_id is not null;

create function moderation.evidence_account()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.subject_account_id := (
    select moderation.subject_owner(c.subject_type, c.subject_id)
    from moderation.cases c where c.case_id = new.case_id);
  return new;
end
$$;

revoke execute on function moderation.evidence_account() from public, anon, authenticated;

create trigger evidence_account before insert on moderation.evidence
  for each row execute function moderation.evidence_account();

-- Evidence taken before this, about members who are still here.
update moderation.evidence e
set subject_account_id = moderation.subject_owner(c.subject_type, c.subject_id)
from moderation.cases c
where c.case_id = e.case_id and e.tombstoned_at is null;

-- As in 0059, plus evidence by the account behind it.
create or replace function moderation.purge_account(account uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  me uuid := actors.actor_of(purge_account.account);
begin
  delete from moderation.reports r where r.reporter_account_id = purge_account.account;
  delete from moderation.sanctions s where s.account_id = purge_account.account;
  delete from moderation.rate_counters c where c.account_id = purge_account.account;
  update moderation.actions a
  set actor_account_id = nullif(a.actor_account_id, purge_account.account),
      subject_account_id = nullif(a.subject_account_id, purge_account.account)
  where a.actor_account_id = purge_account.account
     or a.subject_account_id = purge_account.account;
  update moderation.evidence e
  set tombstoned_at = coalesce(e.tombstoned_at, now()), subject_account_id = null
  where e.subject_account_id = purge_account.account;
  if me is null then
    return;
  end if;
  delete from moderation.hidden_subjects h where h.subject_type = 'profile' and h.subject_id = me;
  update moderation.evidence e set tombstoned_at = now()
  where e.tombstoned_at is null
    and (e.snapshot @> jsonb_build_object('actor_id', me)
         or e.snapshot @> jsonb_build_object('author_actor_id', me)
         or e.snapshot -> 'messages' @> jsonb_build_array(jsonb_build_object(
              'message_id', e.snapshot -> 'message_id', 'sender_actor_id', me)));
  update moderation.evidence e
  set snapshot = jsonb_set(e.snapshot, '{messages}', coalesce((
        select jsonb_agg(x.m order by x.n)
        from jsonb_array_elements(e.snapshot -> 'messages') with ordinality x(m, n)
        where x.m ->> 'sender_actor_id' is distinct from me::text), '[]'))
  where e.snapshot -> 'messages' @> jsonb_build_array(jsonb_build_object('sender_actor_id', me))
    and not e.snapshot -> 'messages' @> jsonb_build_array(jsonb_build_object(
          'message_id', e.snapshot -> 'message_id', 'sender_actor_id', me));
end
$$;
