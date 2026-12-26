-- 0115: an admin takes back a suspension or a page approval from the action log.
begin;
select plan(43);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
create function pg_temp.act(account uuid, id uuid, action text, until timestamptz default null) returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.act(%L, %L, ''A note'', %L)::text',
    jsonb_build_object('subject_type', 'profile', 'subject_id', id), action, until)) $$;
create function pg_temp.undo(account uuid, id bigint, note text default 'A mistake') returns text
language sql as $$
  select pg_temp.as_account(account, format('select api.undo_action(%L, %L)::text', id, note)) $$;
-- What the log says can be taken back about one action.
create function pg_temp.log(account uuid, id bigint) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select concat_ws('' '', coalesce(undo, ''-''), (suspended_until at time zone ''UTC'')::date)
     from api.list_actions() where action_id = %s', id)) $$;
create function pg_temp.standing(id uuid) returns text language sql as $$
  select access_state from identity.accounts where account_id = id $$;
-- The test runs in one transaction: put a suspension's start in the past.
create function pg_temp.begun(id uuid) returns void language sql as $$
  update moderation.sanctions set starts_at = now() - interval '1 hour' where account_id = id $$;

select tests.make_member() as id \gset ad_
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset c_
select tests.make_member() as id \gset d_
insert into identity.roles (account_id, role) values (:'ad_id', 'admin'), (:'m_id', 'moderator');
select actors.actor_of(:'b_id') as id \gset ba_
select actors.actor_of(:'m_id') as id \gset ma_

-- A suspension ----------------------------------------------------------------------------

select pg_temp.act(:'m_id', :'ba_id', 'warn') as id \gset w_
select pg_temp.act(:'m_id', :'ba_id', 'suspend', '2031-05-01') as id \gset s1_
select pg_temp.act(:'m_id', :'ba_id', 'suspend', '2031-02-01') as id \gset s2_
select pg_temp.begun(:'b_id');
select is(pg_temp.standing(:'b_id'), 'suspended', 'fixture: a member suspended twice');
select is(pg_temp.log(:'ad_id', :s2_id), 'end_suspension 2031-05-01',
  'the log says the newest suspension can be ended, and when the last one would end');
select is(
  array[pg_temp.log(:'ad_id', :s1_id), pg_temp.log(:'ad_id', :w_id)], array['-', '-'],
  'and nothing on the older one or on a warning');
select is(
  array[pg_temp.undo(:'m_id', :s2_id), pg_temp.undo(:'c_id', :s2_id), pg_temp.undo(:'b_id', :s2_id)],
  array['kv:forbidden', 'kv:forbidden', 'kv:not_active'],
  'a moderator, a member and the suspended member can''t end it');
select is(
  array[pg_temp.undo(:'ad_id', :s2_id, '  '), pg_temp.undo(:'ad_id', :s2_id, null),
        pg_temp.undo(:'ad_id', :s2_id, repeat('x', 1001)), pg_temp.undo(:'ad_id', 0)],
  array['kv:invalid', 'kv:invalid', 'kv:invalid', 'kv:not_found'],
  'it needs a note, not too long, and an action that exists');
select is(array[pg_temp.undo(:'ad_id', :s1_id), pg_temp.undo(:'ad_id', :w_id)], array['false', 'false'],
  'an action the log doesn''t offer to take back changes nothing');
select is(pg_temp.standing(:'b_id'), 'suspended', 'so the member is still suspended');

select is(pg_temp.undo(:'ad_id', :s2_id, ' Wrong member '), 'true', 'an admin ends it');
select is(pg_temp.standing(:'b_id'), 'active', 'the member can take part again');
select is(pg_temp.as_account(:'b_id', 'select decision from moderation.admit(''follow'')'), 'allow',
  'and write, though the other suspension was longer');
select is(
  (select count(*)::integer from moderation.sanctions
   where account_id = :'b_id' and kind = 'suspension' and until <= now()), 2,
  'both suspensions stay on record, ended');
select is(moderation.trust_tier(:'b_id'), 'low', 'so new posts are still checked first');
select is(
  (select row(action, subject_type, subject_id, subject_account_id, actor_account_id, note)::text
   from moderation.actions order by action_id desc limit 1),
  row('end_suspension', 'profile', :'ba_id'::uuid, :'b_id'::uuid, :'ad_id'::uuid, 'Wrong member')::text,
  'the log has it as an action of its own');
select is(
  (select payload - 'action_id' from kernel.domain_events
   where event_type = 'suspension.ended' order by id desc limit 1),
  jsonb_build_object('account_id', :'b_id'), 'and suspension.ended goes out, ids only');
select is(pg_temp.log(:'ad_id', :s2_id), '-', 'the log no longer offers it');
select is(pg_temp.undo(:'ad_id', :s2_id), 'false', 'a second time changes nothing');
select is(
  (select count(*)::integer from kernel.domain_events where event_type = 'suspension.ended'), 1,
  'and sends nothing');
select is(moderation.end_suspensions(), 0, 'the sweep has nothing left to do');

-- One that ran out by itself.
select pg_temp.act(:'m_id', :'ba_id', 'suspend', '2031-03-01') as id \gset s3_
update moderation.sanctions set starts_at = now() - interval '2 hours', until = now() - interval '1 minute'
where account_id = :'b_id' and until > now();
select is(array[pg_temp.log(:'ad_id', :s3_id), pg_temp.undo(:'ad_id', :s3_id)], array['-', 'false'],
  'a suspension that ran out can''t be ended');

-- A moderator can be suspended by another one; the admin can end that too.
insert into identity.roles (account_id, role) values (:'d_id', 'moderator');
select pg_temp.act(:'d_id', :'ma_id', 'suspend', '2031-03-01') as id \gset s4_
select pg_temp.begun(:'m_id');
select is(pg_temp.undo(:'ad_id', :s4_id), 'true', 'an admin ends a moderator''s suspension');
select is(pg_temp.standing(:'m_id'), 'active', 'who is back');

-- The member asked for deletion while suspended.
select pg_temp.act(:'m_id', actors.actor_of(:'c_id'), 'suspend', '2031-03-01') as id \gset s5_
select pg_temp.begun(:'c_id');
select pg_temp.as_account(:'c_id', 'select api.request_deletion()::text') as done \gset
select is(pg_temp.undo(:'ad_id', :s5_id), 'true', 'a suspension of an account that is leaving is ended');
select is(pg_temp.standing(:'c_id'), 'deletion_pending', 'the account still leaves');
select pg_temp.as_account(:'c_id', 'select api.cancel_deletion()::text') as done \gset
select moderation.end_suspensions() as done \gset
select is(pg_temp.standing(:'c_id'), 'active', 'and if it stays after all, it isn''t suspended');

-- A page's manager ------------------------------------------------------------------------------

insert into actors.actors (kind) values ('page') returning actor_id as pg \gset
insert into actors.pages (actor_id, name, organization_type) values (:'pg', 'Porch Radio',
  (select organization_type from actors.pages where organization_type is not null
   union all select 'other' limit 1));
create function pg_temp.claim(account uuid, page uuid) returns uuid language sql as $$
  select pg_temp.as_account(account, format('select api.submit_claim(%L, ''I run it'')::text', page))::uuid $$;
create function pg_temp.approve(account uuid, claim uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select ''ok'' from (select api.decide_claim(%L, true, null)) x', claim)) $$;
create function pg_temp.newest(what text) returns bigint language sql as $$
  select max(action_id) from moderation.actions where action = what $$;
select pg_temp.claim(:'c_id', :'pg') as id \gset cl1_
select is(pg_temp.approve(:'m_id', :'cl1_id'), 'ok', 'fixture: a claim is approved');
select pg_temp.newest('approve_claim') as id \gset a1_
select is(actors.can_act_as(:'c_id', :'pg'), true, 'fixture: its member manages the page');
select is(pg_temp.log(:'ad_id', :a1_id), 'remove_manager', 'the log says the manager can be removed');
select is(
  pg_temp.as_account(:'ad_id', format('select subject_name from api.list_actions() where action_id = %s', :a1_id)),
  'Porch Radio', 'and which page it is');
select is(
  pg_temp.as_account(:'ad_id', format('select coalesce(subject_name, ''-'') from api.list_actions() where action_id = %s', :s4_id)),
  (select coalesce(display_name, '-') from actors.member_profiles where actor_id = :'ma_id'),
  'a member''s row has the member''s name, as before');
select is(pg_temp.undo(:'m_id', :a1_id), 'kv:forbidden', 'not by a moderator');
select is(pg_temp.undo(:'ad_id', :a1_id, 'Not their page'), 'true', 'an admin removes them');
select is(actors.can_act_as(:'c_id', :'pg'), false, 'they no longer act as the page');
select is((select claimed from actors.pages where actor_id = :'pg'), false, 'and nobody manages it');
select is(
  (select row(action, subject_id, note)::text from moderation.actions order by action_id desc limit 1),
  row('remove_manager', :'pg'::uuid, 'Not their page')::text, 'the log has it');
select is(
  (select payload - 'action_id' from kernel.domain_events
   where event_type = 'page.unclaimed' order by id desc limit 1),
  jsonb_build_object('page_id', :'pg'), 'and page.unclaimed goes out');
select is((select row(state, note)::text from actors.claims where claim_id = :'cl1_id'),
  '(rejected,)', 'their claim no longer says it was approved, and doesn''t show them the note');
select is(pg_temp.undo(:'ad_id', :a1_id), 'false', 'a second time changes nothing');

-- Someone else claims the page next: the first approval can't take it from them.
select pg_temp.claim(:'d_id', :'pg') as id \gset cl2_
select is(pg_temp.approve(:'m_id', :'cl2_id'), 'ok', 'the page can be claimed again');
select is(array[pg_temp.log(:'ad_id', :a1_id), pg_temp.undo(:'ad_id', :a1_id)], array['-', 'false'],
  'the earlier approval stays taken back');
select is(actors.can_act_as(:'d_id', :'pg'), true, 'and the new manager keeps the page');
select is(pg_temp.log(:'ad_id', pg_temp.newest('approve_claim')), 'remove_manager',
  'who can be removed through their own');

-- Who can ask ---------------------------------------------------------------------------------------

select ok(
  not has_function_privilege('anon', 'api.undo_action(bigint,text)', 'execute')
  and not has_function_privilege('anon', 'api.list_actions(jsonb,text)', 'execute')
  and has_function_privilege('authenticated', 'api.list_actions(jsonb,text)', 'execute'),
  'a visitor can''t call either; the admin''s log still opens');
select is(pg_temp.as_account(:'m_id', 'select count(*)::text from api.list_actions()'), 'kv:forbidden',
  'and only an admin reads the log');

select * from finish();
rollback;
