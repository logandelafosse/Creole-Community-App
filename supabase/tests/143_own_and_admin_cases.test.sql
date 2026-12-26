-- 0114: a page's manager doesn't decide cases about the page, and only an admin hides an
-- admin's profile.
begin;
select plan(24);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
create function pg_temp.act(account uuid, target jsonb, action text) returns text language sql as $$
  select regexp_replace(pg_temp.as_account(account,
    format('select api.act(%L, %L, ''A note'')::text', target, action)), '^\d+$', 'done') $$;
create function pg_temp.profile(id uuid) returns jsonb language sql as $$
  select jsonb_build_object('subject_type', 'profile', 'subject_id', id) $$;
create function pg_temp.report(account uuid, id uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select ''ok'' from (select api.report(''profile'', %L, ''spam'')) x', id)) $$;
create function pg_temp.case_of(id uuid) returns uuid language sql as $$
  select case_id from moderation.cases where subject_id = id order by opened_at desc limit 1 $$;
create function pg_temp.in_queue(account uuid, id uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select (count(*) filter (where case_id = %L))::text from api.list_queue(''global'')',
    pg_temp.case_of(id))) $$;
create function pg_temp.opens(account uuid, id uuid) returns text language sql as $$
  select pg_temp.as_account(account, format('select api.get_case(%L) ->> ''state''', pg_temp.case_of(id))) $$;

-- m and m2 moderate, ad and ad2 are admins, r reports. m manages the page pg.
select tests.make_member() as id \gset m_
select tests.make_member() as id \gset m2_
select tests.make_member() as id \gset ad_
select tests.make_member() as id \gset ad2_
select tests.make_member() as id \gset r_
insert into identity.roles (account_id, role) values
  (:'m_id', 'moderator'), (:'m2_id', 'moderator'), (:'ad_id', 'admin'), (:'ad2_id', 'admin');
insert into actors.actors (kind) values ('page') returning actor_id as pg \gset
insert into actors.pages (actor_id, name, claimed) values (:'pg', 'Porch Radio', true);
insert into actors.page_roles (page_actor_id, account_id) values (:'pg', :'m_id');
select pg_temp.report(:'r_id', :'pg') as done \gset

-- A page's manager ---------------------------------------------------------------------

select is(pg_temp.in_queue(:'m2_id', :'pg'), '1', 'a moderator finds the page''s case in the queue');
select is(pg_temp.in_queue(:'m_id', :'pg'), '0', 'the moderator who manages the page doesn''t');
select is(pg_temp.opens(:'m2_id', :'pg'), 'open', 'the first one opens it');
select is(pg_temp.opens(:'m_id', :'pg'), 'kv:forbidden', 'the manager can''t');
select is(
  (select moderation.may_open_case(:'m_id', c) from moderation.cases c where c.case_id = pg_temp.case_of(:'pg')),
  false, 'nor, by the same rule, its photos');
select is(pg_temp.act(:'m_id', jsonb_build_object('case_id', pg_temp.case_of(:'pg')), 'dismiss'),
  'kv:forbidden', 'nor dismiss it');
select is(pg_temp.act(:'m2_id', pg_temp.profile(:'pg'), 'hide'), 'done', 'the other hides the page');
select is(pg_temp.act(:'m_id', pg_temp.profile(:'pg'), 'restore'), 'kv:forbidden',
  'the manager can''t restore it');
select is(moderation.is_hidden('profile', :'pg'), true, 'so it stays hidden');
update actors.actors set status = 'inactive' where actor_id = :'pg';
select is(pg_temp.act(:'m_id', pg_temp.profile(:'pg'), 'restore'), 'kv:forbidden',
  'whatever the page''s status');
update actors.actors set status = 'active' where actor_id = :'pg';
select is(pg_temp.act(:'m2_id', pg_temp.profile(:'pg'), 'restore'), 'done', 'the other moderator can');

insert into actors.page_roles (page_actor_id, account_id) values (:'pg', :'ad_id');
select is(pg_temp.act(:'ad_id', pg_temp.profile(:'pg'), 'hide'), 'kv:forbidden',
  'an admin who manages the page is held to the same');
delete from actors.page_roles where account_id in (:'m_id', :'ad_id');
select is(pg_temp.opens(:'m_id', :'pg'), 'resolved', 'a moderator who no longer manages it opens the case');
select is(pg_temp.act(:'m_id', pg_temp.profile(:'pg'), 'hide'), 'done', 'and decides it');

-- An admin's profile --------------------------------------------------------------------

select actors.actor_of(:'ad_id') as id \gset ada_
select actors.actor_of(:'m2_id') as id \gset m2a_
select is(pg_temp.act(:'m_id', pg_temp.profile(:'ada_id'), 'hide'), 'kv:forbidden',
  'a moderator can''t hide an admin''s profile');
select is(moderation.is_hidden('profile', :'ada_id'), false, 'so it stays up');
select pg_temp.report(:'r_id', :'ada_id') as done \gset
select is(pg_temp.act(:'m_id', jsonb_build_object('case_id', pg_temp.case_of(:'ada_id')), 'hide'),
  'kv:forbidden', 'nor through a case');
select is(pg_temp.act(:'m_id', jsonb_build_object('case_id', pg_temp.case_of(:'ada_id')), 'dismiss'),
  'done', 'but they can dismiss the case');
select is(pg_temp.act(:'ad_id', pg_temp.profile(:'ada_id'), 'hide'), 'kv:forbidden',
  'an admin can''t hide their own');
select is(pg_temp.act(:'ad2_id', pg_temp.profile(:'ada_id'), 'hide'), 'done', 'another admin can');
select is(pg_temp.act(:'m_id', pg_temp.profile(:'ada_id'), 'restore'), 'done', 'anyone who moderates restores it');
select is(pg_temp.act(:'m_id', pg_temp.profile(:'m2a_id'), 'hide'), 'done',
  'a moderator''s profile can still be hidden by a moderator');

-- As before for everyone else -------------------------------------------------------------

select is(
  array[moderation.is_own_subject(:'m_id', 'profile', actors.actor_of(:'m_id')),
        moderation.is_own_subject(:'m_id', 'profile', :'ada_id'),
        moderation.is_own_subject(:'m_id', 'post', gen_random_uuid())],
  array[true, false, false], 'a profile is its member''s own, and something gone is nobody''s');
select is(
  (select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'moderation' and p.proname = 'is_own_subject'
     and has_function_privilege('authenticated', p.oid, 'execute')),
  0, 'members can''t ask who manages a page');

select * from finish();
rollback;
