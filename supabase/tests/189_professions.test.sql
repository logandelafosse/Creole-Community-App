-- 0167: a member says what they do for work, from one list, and others find them by it.
-- api.list_people lists only members who chose a profession, by name, filtered by
-- profession, name or place, and Kouri-Vini, and leaves out whoever the caller may not see.
begin;
select plan(40);

create function pg_temp.patch(account uuid, patch jsonb) returns text
language sql as $$
  select tests.as_account(account, format(
    'select ''ok'' from (select api.update_my_profile(%L)) x', patch))
$$;

-- The names the caller lists, in order, or the error.
create function pg_temp.people(account uuid, profession text default null,
  search text default null, speaks_kv boolean default false, cursor text default null)
returns text
language sql as $$
  select tests.as_account(account, format(
    'select coalesce(string_agg(name, '','' order by ord), '''')
     from api.list_people(%L, %L, %L, %L) with ordinality x(actor_id, name, avatar_media_id,
       place, languages, kv_level, professions, next_cursor, ord)',
    profession, search, speaks_kv, cursor))
$$;

select tests.make_member() as id \gset v_
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset b_
select tests.make_member() as id \gset c_
select tests.make_member() as id \gset d_
select tests.make_account() as id \gset gate_
select actors.actor_of(:'v_id') as v_actor, actors.actor_of(:'a_id') as a_actor,
       actors.actor_of(:'b_id') as b_actor, actors.actor_of(:'c_id') as c_actor \gset

-- The profile ----------------------------------------------------------------------------

select is(pg_temp.patch(:'a_id',
  '{"display_name": "Zoë", "place": "Café Row", "kv_level": "fluent",
    "professions": ["plumber", "musician", "plumber"]}'), 'ok', 'a member adds professions');
select is(tests.as_account(:'a_id', 'select professions::text from api.my_profile'),
  '{plumber,musician}', 'each one once, in their order, on their own profile');
select is(tests.as_account(:'v_id', format(
  'select professions::text from api.actor_view where actor_id = %L', :'a_actor')),
  '{plumber,musician}', 'and other members see them there');
select ok(actors.profile_snapshot(:'a_actor') @> '{"professions": ["musician", "plumber"]}',
  'the copy of a reported profile has them');
select is(pg_temp.patch(:'d_id', '{"professions": ["locksmith", "language_teacher"]}'), 'ok',
  'and those added later (0168)');
select is(pg_temp.patch(:'a_id', '{"bio": "Hello"}'), 'ok', 'another change');
select is(tests.as_account(:'a_id', 'select professions::text from api.my_profile'),
  '{plumber,musician}', 'leaves them as they were');
select is(pg_temp.patch(:'a_id', '{"professions": ["wizard"]}'), 'kv:invalid',
  'a word that is not on the list is refused');
select is(pg_temp.patch(:'a_id', '{"professions": ["plumber", null]}'), 'kv:invalid',
  'and an empty one');
select is(pg_temp.patch(:'a_id', '{"professions": "plumber"}'), 'kv:invalid',
  'and one that is not in a list');
select is(pg_temp.patch(:'a_id', '{"professions": ["nurse", "cook", "driver", "artist"]}'),
  'kv:invalid', 'and more than three');
select is(tests.as_account(:'a_id', 'select professions::text from api.my_profile'),
  '{plumber,musician}', 'a refusal changes nothing');
select is(pg_temp.patch(:'gate_id', '{"professions": ["nurse"]}'), 'kv:not_active',
  'an account at the gate can''t add one');

-- Finding people --------------------------------------------------------------------------

select is(pg_temp.patch(:'b_id', '{"display_name": "amos", "place": "Lafayette",
  "languages": ["lou", "en"], "professions": ["plumber"]}'), 'ok', 'fixture');
select is(pg_temp.patch(:'c_id', '{"display_name": "Cora", "languages": ["lou"],
  "kv_level": "learning", "professions": ["nurse"]}'), 'ok', 'fixture');
select is(pg_temp.patch(:'d_id', '{"display_name": "Dee", "kv_level": "native",
  "professions": null}'), 'ok',
  'fixture: a member with no profession');

select is(pg_temp.people(:'v_id'), 'amos,Cora,Zoë',
  'members who chose a profession, by name, and nobody who didn''t');
select is(pg_temp.people(:'v_id', 'plumber'), 'amos,Zoë', 'by profession');
select is(pg_temp.people(:'v_id', 'wizard'), '', 'a word off the list finds nobody');
select is(pg_temp.people(:'v_id', null, ' ZOE '), 'Zoë', 'by name, whatever the accents and case');
select is(pg_temp.people(:'v_id', null, 'cafe'), 'Zoë', 'by place');
select is(pg_temp.people(:'v_id', null, '%'), '', 'a % is a plain character');
select is(pg_temp.people(:'v_id', null, null, true), 'amos,Zoë',
  'speaks Kouri-Vini: a level above learning, or the language with no level given');
select is(pg_temp.people(:'v_id', 'plumber', 'lafay', true), 'amos', 'all three together');
select is(pg_temp.people(:'a_id'), 'amos,Cora,Zoë', 'a member finds their own row');
select is(tests.as_account(:'v_id',
  'select row(place, languages, kv_level, professions)::text from api.list_people(''nurse'')'),
  '(,{lou},learning,{nurse})', 'a row has what the profile shows');

-- Who is left out.
insert into graph.blocks (blocker_actor_id, blocked_actor_id) values (:'v_actor', :'b_actor');
select is(pg_temp.people(:'v_id', 'plumber'), 'Zoë', 'not somebody I block');
select is(pg_temp.people(:'b_id', 'plumber'), 'amos,Zoë', 'fixture: they still find others');
select is(pg_temp.patch(:'v_id', '{"display_name": "Vee", "professions": ["cook"]}'), 'ok', 'fixture');
select is(pg_temp.people(:'b_id', 'cook'), '', 'and they don''t find me');
delete from graph.blocks;
insert into graph.mutes (muter_actor_id, muted_actor_id) values (:'v_actor', :'b_actor');
select is(pg_temp.people(:'v_id', 'plumber'), 'Zoë', 'nor somebody I mute');
delete from graph.mutes;
insert into moderation.hidden_subjects (subject_type, subject_id) values ('profile', :'a_actor');
select is(pg_temp.people(:'v_id', 'plumber'), 'amos', 'nor a hidden profile');
delete from moderation.hidden_subjects;
update actors.actors set status = 'inactive' where actor_id = :'c_actor';
select is(pg_temp.people(:'v_id', 'nurse'), '', 'nor somebody suspended or leaving');

select is(pg_temp.people(:'gate_id'), 'kv:not_active', 'an account at the gate finds nobody');
select ok(not has_function_privilege('anon', 'api.list_people(text,text,boolean,text)', 'execute'),
  'nor does anyone signed out');
select is(tests.as_account(null, 'select count(*)::text from api.list_people()'),
  'kv:unauthenticated', 'a call without an account is refused');

-- Paging: 31 painters make a full page with a cursor, then one more. (102 checks the index.)
create temp table painters as select i, tests.make_member() as id from generate_series(1, 31) i;
update actors.member_profiles m
set display_name = 'Painter ' || lpad(p.i::text, 2, '0'), professions = array['painter']
from painters p where m.actor_id = actors.actor_of(p.id);
select tests.as_account(:'v_id',
  'select next_cursor from api.list_people(''painter'') where next_cursor is not null') as cursor \gset
select is(tests.as_account(:'v_id',
  'select count(*)::text || '','' || count(next_cursor)::text from api.list_people(''painter'')'),
  '30,1', 'a full page has 30 rows and a cursor');
select is(pg_temp.people(:'v_id', 'painter', null, false, :'cursor'), 'Painter 31',
  'which reads the rest');
select is(pg_temp.people(:'v_id', null, null, false, 'nope!'), 'kv:invalid',
  'a malformed cursor is refused');

select is(array(select object from tests.invariant_violations()
                where object ~ '(list_people|update_my_profile|my_profile|actor_view)'),
  '{}'::text[], 'and the invariants hold');

select * from finish();
rollback;
