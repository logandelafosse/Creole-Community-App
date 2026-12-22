-- K81: page claims. A member claims an organization page that has no manager,
-- with proof; only the claimant and moderators read a claim and its proof; a
-- moderator's approval makes the claimant the page's manager, and every
-- decision is logged and told to the claimant.
begin;
select plan(67);

-- As the member, or as the server when `account` is null.
create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  if account is null then perform tests.set_service(); else perform tests.set_member(account); end if;
  execute sql into result;
  perform tests.reset_role();
  return coalesce(result, '');
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

-- Claim a page: the claim's id, or the error.
create function pg_temp.claim(account uuid, page uuid, proof text default 'I run it',
                              photos uuid[] default '{}') returns text
language sql as $$
  select pg_temp.as_account(account,
    format('select api.submit_claim(%L, %L, %L)::text', page, proof, photos))
$$;

create function pg_temp.decide(account uuid, claim text, approve boolean, note text default null)
returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select ''ok'' from (select api.decide_claim(%L, %L, %L)) x', claim, approve, note))
$$;

-- The pending claims a caller lists, as claimant names in order, or the error.
create function pg_temp.queue(account uuid) returns text
language sql as $$
  select pg_temp.as_account(account,
    'select coalesce(string_agg(claimant_name || '':'' || proof_text || '':''
       || cardinality(proof_media_ids), '','' order by created_at, claim_id), '''')
     from api.list_claims()')
$$;

create function pg_temp.my_claims(account uuid) returns text
language sql as $$
  select pg_temp.as_account(account,
    'select coalesce(string_agg(state || '':'' || coalesce(note, ''-''), '','' order by created_at),
       '''') from api.my_claims')
$$;

create function pg_temp.deliver(event bigint) returns text
language sql as $$
  select pg_temp.as_account(null, format('select api.deliver_notifications(%s)::text', event))
$$;

-- People: claimants b, c and d, a moderator, an admin, a moderator who will
-- lose the role, an account in the gate, and the manager of a managed page.
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset c_
select tests.make_member() as id \gset d_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset adm_
select tests.make_member() as id \gset ex_
select tests.make_member() as id \gset mgr_
select tests.make_account() as id \gset gate_
insert into identity.roles (account_id, role) values
  (:'m_id', 'moderator'), (:'adm_id', 'admin'), (:'ex_id', 'moderator');
update actors.member_profiles set display_name = 'Bea' where actor_id = actors.actor_of(:'b_id');
update actors.member_profiles set display_name = 'Cy' where actor_id = actors.actor_of(:'c_id');

select actors.upsert_organization('t', 'cafe', 'Café Kréyòl', null, 'food') as id \gset cafe_
select actors.upsert_organization('t', 'band', 'Bon Temps Band', null, 'music') as id \gset band_
select actors.upsert_organization('t', 'run', 'Managed Hall', null, 'music') as id \gset run_
select actors.upsert_organization('t', 'none', 'No Type') as id \gset none_
select actors.upsert_organization('t', 'gone', 'Gone', null, 'music') as id \gset gone_
select actors.upsert_organization('t', 'hid', 'Hidden', null, 'music') as id \gset hid_
update actors.actors set status = 'inactive' where actor_id = :'gone_id';
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'hid_id');
insert into actors.page_roles (page_actor_id, account_id) values (:'run_id', :'mgr_id');

-- Photos: five claim photos and a post photo of b's, a claim photo of c's.
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
select id, :'b_id', 'claim', 'claims', :'b_id' || '/' || id, 10, 10, 100
from (select gen_random_uuid() as id from generate_series(1, 5)) g;
select array_agg(media_id order by media_id) as ids from media.media
where owner_account_id = :'b_id' \gset bphotos_
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
select id, :'b_id', 'post', 'posts', :'b_id' || '/' || id, 10, 10, 100
from (select gen_random_uuid() as id) g;
insert into media.media (media_id, owner_account_id, purpose, bucket, path, width, height, bytes)
select id, :'c_id', 'claim', 'claims', :'c_id' || '/' || id, 10, 10, 100
from (select gen_random_uuid() as id) g
returning media_id as id \gset cphoto_
select media_id as id from media.media where owner_account_id = :'b_id' and purpose = 'post' \gset bpost_

-- Submitting -------------------------------------------------------------------------

select pg_temp.claim(:'b_id', :'cafe_id', '  I own the café  ', ((:'bphotos_ids')::uuid[])[1:2])
  as id \gset bclaim_
select ok(:'bclaim_id' ~ '^[0-9a-f-]{36}$', 'a member claims an unmanaged organization page');
select is((select row(state, proof_text, cardinality(proof_media_ids))::text from actors.claims
           where claim_id = :'bclaim_id'::uuid), '(pending,"I own the café",2)',
  'the claim is pending with the trimmed proof and its photos');
select is((select payload - 'recipients' from kernel.domain_events
           where event_type = 'claim.submitted' order by id desc limit 1),
  jsonb_build_object('claim_id', :'bclaim_id', 'page_id', :'cafe_id'),
  'claim.submitted carries ids only');
select is((select array_agg(x->>'account' order by x->>'account') from kernel.domain_events e,
             jsonb_array_elements(e.payload->'recipients') x
           where e.event_type = 'claim.submitted' and e.payload->>'claim_id' = :'bclaim_id'),
  (select array_agg(a::text order by a::text) from unnest(array[:'m_id', :'adm_id', :'ex_id']::uuid[]) a),
  'its recipients are the moderators and admins');
select is(pg_temp.claim(:'b_id', :'cafe_id'), 'kv:conflict', 'one pending claim per member and page');
select pg_temp.claim(:'c_id', :'cafe_id', 'Me too', array[:'cphoto_id']::uuid[]) as id \gset cclaim_
select ok(:'cclaim_id' ~ '^[0-9a-f-]{36}$', 'another member may claim the same page');

select is(pg_temp.claim(:'d_id', :'run_id'), 'kv:conflict', 'a page with a manager can''t be claimed');
select is(pg_temp.claim(:'d_id', :'none_id'), 'kv:invalid',
  'a page with no organization type can''t be claimed');
select is(
  array[pg_temp.claim(:'d_id', actors.actor_of(:'c_id')), pg_temp.claim(:'d_id', :'gone_id'),
        pg_temp.claim(:'d_id', :'hid_id'), pg_temp.claim(:'d_id', gen_random_uuid())],
  array['kv:not_found', 'kv:not_found', 'kv:not_found', 'kv:not_found'],
  'a member, an inactive, a hidden or an unknown page can''t be claimed');
select is(
  array[pg_temp.claim(:'d_id', :'band_id', '   '),
        pg_temp.claim(:'d_id', :'band_id', repeat('a', 2001))],
  array['kv:invalid', 'kv:invalid'], 'the proof text is required and at most 2000 characters');
select is(pg_temp.claim(:'b_id', :'band_id', 'mine', (:'bphotos_ids')::uuid[]),
  'kv:too_many_photos', 'more photos than actors.claim_max_photos is refused');
select is(
  array[pg_temp.claim(:'b_id', :'band_id', 'mine', array[:'cphoto_id']::uuid[]),
        pg_temp.claim(:'b_id', :'band_id', 'mine', array[:'bpost_id']::uuid[]),
        pg_temp.claim(:'b_id', :'band_id', 'mine', array[gen_random_uuid()])],
  array['kv:invalid', 'kv:invalid', 'kv:invalid'],
  'photos must be the claimant''s own, uploaded for a claim');
select is(pg_temp.claim(:'gate_id', :'band_id'), 'kv:not_active',
  'an account still in the gate can''t claim');
select is(pg_temp.as_account(null, format('select api.submit_claim(%L, %L)', :'band_id', 'x')),
  'kv:unauthenticated', 'nor can the server without a member');
insert into moderation.word_filter (term, list) values ('zzblocked', 'block');
select is(pg_temp.claim(:'d_id', :'band_id', 'it is zzblocked'), 'kv:blocked_term',
  'the proof passes moderation.admit');
select ok(exists (select from media.referrers where table_name = 'claims'),
  'claim photos are media referrers');

-- Reading ------------------------------------------------------------------------------

select is(pg_temp.my_claims(:'b_id'), 'pending:-', 'the claimant reads their claim');
select is(pg_temp.as_account(:'c_id', 'select count(*)::text from actors.claims'), '1',
  'a member reads only their own claims from the table');
select is(pg_temp.as_account(:'d_id',
    format('select count(*)::text from actors.claims where claim_id = %L', :'bclaim_id')), '0',
  'another member reads no one else''s claim');
select is(pg_temp.queue(:'d_id'), 'kv:forbidden', 'a member can''t list claims');
select is(pg_temp.queue(:'m_id'), 'Bea:I own the café:2,Cy:Me too:1',
  'a moderator lists pending claims oldest first, with the proof');
select is(pg_temp.queue(:'adm_id'), 'Bea:I own the café:2,Cy:Me too:1', 'so does an admin');
-- 29 more claims make two pages of the queue.
insert into actors.claims (page_actor_id, account_id, proof_text)
select actors.upsert_organization('t', 'p' || i, 'Page ' || i, null, 'food'), :'d_id', 'p' || i
from generate_series(1, 29) i;
select is(pg_temp.as_account(:'m_id', 'select count(*) || '':'' || count(next_cursor)
    || '':'' || bool_and(next_cursor is null or proof_text = ''p28'') from api.list_claims()'),
  '30:1:true', 'the queue comes 30 to a page, the last row carrying the cursor');
select is(pg_temp.as_account(:'m_id', 'select string_agg(proof_text, '','') from api.list_claims(
    (select next_cursor from api.list_claims() where next_cursor is not null))'),
  'p29', 'the cursor carries on after the last row shown');
delete from actors.claims where account_id = :'d_id';
select is(pg_temp.as_account(:'m_id', 'select count(*)::text from api.list_claims(''!'')'),
  'kv:invalid', 'a bad cursor is refused');
select is(pg_temp.as_account(:'m_id', format(
    'select count(*)::text from media.media where media_id = %L', :'cphoto_id')), '1',
  'a moderator reads a claim photo');
select is(pg_temp.as_account(:'d_id', format(
    'select count(*)::text from media.media where media_id = %L', :'cphoto_id')), '0',
  'another member doesn''t');
select is(pg_temp.as_account(:'m_id', 'select count(*)::text from moderation.actions'),
  'permission denied for table actions', 'members can''t read the moderation log');

-- Deciding ------------------------------------------------------------------------------

select is(pg_temp.decide(:'d_id', :'bclaim_id', true), 'kv:forbidden', 'a member can''t decide');
select is(pg_temp.decide(:'m_id', gen_random_uuid()::text, true), 'kv:not_found',
  'an unknown claim is not found');
select is(pg_temp.decide(:'m_id', :'bclaim_id', null), 'kv:invalid', 'approve is required');
select is(pg_temp.decide(:'m_id', :'bclaim_id', true), 'ok', 'a moderator approves');
select ok(actors.can_act_as(:'b_id', :'cafe_id'), 'approval makes the claimant a manager');
select ok((select claimed from actors.pages where actor_id = :'cafe_id'), 'and marks the page claimed');
select is(pg_temp.my_claims(:'b_id'), 'approved:-', 'the claimant reads the result');
select is(pg_temp.my_claims(:'c_id'), 'rejected:-', 'the other pending claim for the page is rejected');
select is((select string_agg(action || ':' || subject_type || ':' || subject_id, ','
                             order by action_id) from moderation.actions where actor_account_id = :'m_id'),
  'approve_claim:profile:' || :'cafe_id' || ',reject_claim:profile:' || :'cafe_id',
  'both decisions are in the moderation log, against the page');
select is((select count(*)::int from moderation.actions where scope_kind = 'global'), 2,
  'at global scope');
select is((select string_agg(payload->>'claim_id' || ':' || (payload->>'approved') || ':'
             || (payload->'recipients'->0->>'account'), ',' order by id)
           from kernel.domain_events where event_type = 'claim.decided'),
  :'bclaim_id' || ':true:' || :'b_id' || ',' || :'cclaim_id' || ':false:' || :'c_id',
  'claim.decided goes to each claimant, with ids only');
select is(pg_temp.decide(:'m_id', :'bclaim_id', false), 'kv:already_decided',
  'a decided claim can''t be decided again');
select is(pg_temp.claim(:'d_id', :'cafe_id'), 'kv:conflict', 'a claimed page can''t be claimed');

select actors.upsert_organization('t', 'cafe', 'Renamed by sync', null, 'food') \gset
select is((select name from actors.pages where actor_id = :'cafe_id'), 'Café Kréyòl',
  'a source sync no longer overwrites a claimed page');

-- Rejection with a note, a moderator's own claim, and a page that gained a manager.
select pg_temp.claim(:'d_id', :'band_id', 'Band leader') as id \gset dclaim_
select is(pg_temp.decide(:'m_id', :'dclaim_id', false, '  Send a photo of the sign.  '), 'ok',
  'a moderator rejects with a note');
select is(pg_temp.my_claims(:'d_id'), 'rejected:Send a photo of the sign.',
  'the claimant reads the note');
select ok(not actors.can_act_as(:'d_id', :'band_id'), 'a rejected claimant is not a manager');
select is(pg_temp.decide(:'m_id', :'dclaim_id', false, repeat('a', 1001)), 'kv:invalid',
  'a note is at most 1000 characters');
select pg_temp.claim(:'m_id', :'band_id', 'My band') as id \gset mclaim_
select is(pg_temp.decide(:'m_id', :'mclaim_id', true), 'kv:forbidden',
  'a moderator can''t decide their own claim');
select pg_temp.claim(:'d_id', :'band_id', 'Band leader again') as id \gset d2claim_
insert into actors.page_roles (page_actor_id, account_id) values (:'band_id', :'mgr_id');
select is(pg_temp.decide(:'adm_id', :'d2claim_id', true), 'kv:conflict',
  'a claim for a page that gained a manager can''t be approved');
select is(pg_temp.decide(:'adm_id', :'d2claim_id', false), 'ok', 'but it can be rejected');

-- Approval needs a page still shown and a claimant who may still take part.
select actors.upsert_organization('t', 'late', 'Late Page', null, 'food') as id \gset late_
select pg_temp.claim(:'b_id', :'late_id', 'Mine') as id \gset lclaim_
select pg_temp.claim(:'adm_id', :'late_id', 'Mine') as id \gset aclaim_
select is(pg_temp.decide(:'adm_id', :'aclaim_id', false), 'kv:forbidden',
  'nor can an admin decide their own');
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'late_id');
select pg_temp.decide(:'m_id', :'lclaim_id', true) as hidden \gset
delete from moderation.hidden_subjects where subject_id = :'late_id';
update actors.actors set status = 'inactive' where actor_id = :'late_id';
select pg_temp.decide(:'m_id', :'lclaim_id', true) as inactive \gset
update actors.actors set status = 'active' where actor_id = :'late_id';
insert into moderation.sanctions (account_id, kind, until) values (:'b_id', 'suspension', now() + interval '1 day');
select is(array[:'hidden', :'inactive', pg_temp.decide(:'m_id', :'lclaim_id', true)],
  array['kv:invalid_transition', 'kv:invalid_transition', 'kv:invalid_transition'],
  'a hidden or inactive page, or a suspended claimant, stops an approval');
delete from moderation.sanctions where account_id = :'b_id';
select is(pg_temp.decide(:'m_id', :'lclaim_id', false, 'it is zzblocked'), 'kv:blocked_term',
  'the note passes moderation.admit');
select is((select string_agg(action_kind || ':' || count, ',') from moderation.rate_counters
           where account_id = :'m_id'), 'claim:1',
  'a moderator''s decisions don''t count against their own claims');
select is((select count(*)::int from unnest(array['new', 'standard', 'low']) t,
             moderation.limit_for('claim', t)), 3, 'claims have a limit in each trust tier');
select throws_ok($$select moderation.log_action(null, 'global', null, 'x', 'claim', gen_random_uuid())$$,
  '23503', null, 'the log refuses a subject type that isn''t registered');

-- Notifications -------------------------------------------------------------------------

delete from identity.roles where account_id = :'ex_id';
select is(array[pg_temp.queue(:'ex_id'), pg_temp.decide(:'ex_id', :'lclaim_id', false)],
  array['kv:forbidden', 'kv:forbidden'], 'a former moderator can''t list or decide claims');
select is(pg_temp.deliver((select min(id) from kernel.domain_events where event_type = 'claim.submitted')),
  '2', 'claim.submitted notifies the accounts that still moderate');
select is((select string_agg(n.recipient_account_id::text, ',' order by n.recipient_account_id)
           from notifications.notifications n where n.type = 'claim_submitted'),
  (select string_agg(a::text, ',' order by a) from unnest(array[:'m_id', :'adm_id']::uuid[]) a),
  'the moderator and the admin, not the claimant');
select is((select row(actor_id, subject_type, subject_id, params)::text
           from notifications.notifications where type = 'claim_submitted' limit 1),
  row(:'cafe_id'::uuid, 'claim', :'bclaim_id'::uuid,
      jsonb_build_object('claim_id', :'bclaim_id', 'page_id', :'cafe_id'))::text,
  'it names the page and the claim, ids only');
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (actors.actor_of(:'b_id'), :'cafe_id');
select is(pg_temp.deliver((select min(id) from kernel.domain_events where event_type = 'claim.decided')),
  '1', 'claim.decided tells the claimant, now the page''s manager');
select is((select row(recipient_account_id, actor_id, params ->> 'result')::text
           from notifications.notifications where type = 'claim_decided'),
  row(:'b_id'::uuid, :'cafe_id'::uuid, 'approved')::text, 'that the claim was approved');
select is(pg_temp.deliver((select id from kernel.domain_events
                           where event_type = 'claim.decided' and payload->>'claim_id' = :'cclaim_id')),
  '1', 'the other claimant is told too');
select is((select params ->> 'result' from notifications.notifications
           where type = 'claim_decided' and recipient_account_id = :'c_id'), 'rejected',
  'that their claim was rejected');
insert into graph.mutes (muter_actor_id, muted_actor_id) values (actors.actor_of(:'m_id'), :'cafe_id');
select is(array[pg_temp.as_account(:'b_id', 'select string_agg(type, '','') from api.list_notifications()'),
                pg_temp.as_account(:'m_id', 'select string_agg(type, '','') from api.list_notifications()')],
  array['claim_decided', 'claim_submitted'],
  'the claimant who blocked the page and the moderator who muted it still read them');
select is((select count(*)::int from notifications.notification_types
           where type in ('claim_submitted', 'claim_decided') and default_on), 2,
  'both claim notification types exist and are on by default');

-- The log is append only.
select is(pg_temp.as_account(null, 'update moderation.actions set note = ''x'' returning 1'),
  'permission denied for table actions', 'the server can''t change a log row');
select is(pg_temp.as_account(null, 'delete from moderation.actions returning 1'),
  'permission denied for table actions', 'nor delete one');

select * from finish();
rollback;
