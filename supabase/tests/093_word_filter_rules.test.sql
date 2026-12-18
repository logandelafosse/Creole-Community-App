-- K92: the admin word filter editor (api.update_word_filter, api.list_word_filter)
-- and publishing a new rules version (api.publish_rules), both logged.
begin;
select plan(39);

create function pg_temp.as_account(account uuid, sql text) returns text language plpgsql as $$
declare result text;
begin
  perform tests.set_member(account); execute sql into result; perform tests.reset_role(); return result;
exception when others then perform tests.reset_role(); return sqlerrm;
end $$;
create function pg_temp.filter(account uuid, patch jsonb) returns text language sql as $$
  select pg_temp.as_account(account, format('select api.update_word_filter(%L)::text', patch)) $$;
-- The filter as the admin reads it: term:list:version, by term.
create function pg_temp.terms(account uuid) returns text language sql as $$
  select pg_temp.as_account(account,
    $q$select coalesce(string_agg(term || ':' || list || ':' || version, ' ' order by term), '')
       from api.list_word_filter() where term like 'zzk%'$q$) $$;
-- A post's state, or the error.
create function pg_temp.post(account uuid, body text) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select state from api.create_post(acting_as => %L, content_language => ''en'', text => %L)',
    actors.actor_of(account), body)) $$;
create function pg_temp.comment(account uuid, post uuid, body text) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select api.add_comment(%L, %L, %L)::text', post, body, actors.actor_of(account))) $$;
create function pg_temp.logged(action text) returns integer language sql as $$
  select count(*)::integer from moderation.actions a where a.action = logged.action $$;

-- People: an admin, a moderator and a member.
select tests.make_member() as id \gset ad_
insert into identity.roles (account_id, role) values (:'ad_id', 'admin');
select tests.make_member() as id \gset m_
insert into identity.roles (account_id, role) values (:'m_id', 'moderator');
select tests.make_member() as id \gset x_

-- Only an admin edits or reads the filter -----------------------------------------------

select is(pg_temp.filter(:'x_id', '{"block": ["zzkone"]}'), 'kv:forbidden',
  'a member cannot change the word filter');
select is(pg_temp.filter(:'m_id', '{"block": ["zzkone"]}'), 'kv:forbidden',
  'a moderator cannot change the word filter');
select is(pg_temp.as_account(:'x_id', 'select count(*)::text from api.list_word_filter()'),
  'kv:forbidden', 'a member cannot read the word filter');
select is(pg_temp.as_account(:'m_id', 'select count(*)::text from api.list_word_filter()'),
  'kv:forbidden', 'a moderator cannot read it either');
select ok(not has_function_privilege('anon', 'api.update_word_filter(jsonb)', 'execute')
      and not has_function_privilege('anon', 'api.list_word_filter()', 'execute'),
  'a visitor cannot call either');
select is(pg_temp.terms(:'ad_id'), '', 'no refused call added a term');

-- A new term takes effect on the next write ----------------------------------------------

select is(pg_temp.post(:'x_id', 'a first post'), 'published', 'a post without the term is published');
select post_id as id from content.posts where account_id = :'x_id' \gset p_
select is(pg_temp.post(:'x_id', 'Hello ZZKone there'), 'published',
  'before the change, the word passes');

select is(pg_temp.filter(:'ad_id', '{"block": [" ZZKÓne "], "hold": ["zzktwo"]}'), '2',
  'an admin adds a block term and a hold term; two terms changed');
select is(pg_temp.terms(:'ad_id'), 'zzkone:block:1 zzktwo:hold:1',
  'the terms are stored normalized, each on its list');
select is(pg_temp.post(:'x_id', 'Hello ZZKone there'), 'kv:blocked_term',
  'the next post with the block term is refused');
select is(pg_temp.comment(:'x_id', :'p_id', 'so zzkóne'), 'kv:blocked_term',
  'and so is the next comment');
select is(pg_temp.post(:'x_id', 'a zzktwo post'), 'held', 'a post with the hold term is held');

select is(pg_temp.logged('update_word_filter'), 1, 'the change is logged once');
select is(
  (select row(actor_account_id, scope_kind, scope_id, subject_type, subject_id,
              subject_account_id, note)::text
   from moderation.actions where action = 'update_word_filter'),
  row(:'ad_id'::uuid, 'global', null::uuid, 'community',
      '00000000-0000-0000-0000-000000000000'::uuid, null::uuid,
      'block: zzkone; hold: zzktwo')::text,
  'the log names the admin, the community as subject, and the terms in the note');
select is(
  (select payload from kernel.domain_events where event_type = 'word_filter.updated'),
  jsonb_build_object('action_id',
    (select action_id from moderation.actions where action = 'update_word_filter'),
    'changed', 2),
  'word_filter.updated carries the action id and a count, no terms');
select is(
  pg_temp.as_account(:'ad_id', $$select row(action, subject_type, note)::text
    from api.list_actions() where action = 'update_word_filter'$$),
  '(update_word_filter,community,"block: zzkone; hold: zzktwo")',
  'the admin sees the change in the action log');

-- Moving and removing ---------------------------------------------------------------------

select is(pg_temp.filter(:'ad_id', '{"block": ["zzktwo"], "remove": ["zzkone", "zzknone"]}'),
  '2', 'moving a term to the block list and removing one counts two changes');
select is(pg_temp.terms(:'ad_id'), 'zzktwo:block:2',
  'the removed term is gone and the moved term has a new version');
select is(pg_temp.post(:'x_id', 'Hello zzkone again'), 'published',
  'a removed term no longer stops the next post');
select is(pg_temp.post(:'x_id', 'now zzktwo'), 'kv:blocked_term',
  'a term moved to the block list now refuses');
select is(
  (select note from moderation.actions where action = 'update_word_filter'
   order by action_id desc limit 1),
  'block: zzktwo; remove: zzkone', 'the note lists only what changed');

select is(pg_temp.filter(:'ad_id', '{"block": ["zzktwo"], "remove": ["zzknone"]}'), '0',
  'a patch that changes nothing returns 0');
select is(pg_temp.logged('update_word_filter'), 2, 'and logs nothing');
select is(
  (select count(*)::integer from kernel.domain_events where event_type = 'word_filter.updated'),
  2, 'and emits nothing');

select is(
  array[
    pg_temp.filter(:'ad_id', '[]'),
    pg_temp.filter(:'ad_id', '{"other": ["x"]}'),
    pg_temp.filter(:'ad_id', '{"block": ["  "]}'),
    pg_temp.filter(:'ad_id', '{"block": [1]}'),
    pg_temp.filter(:'ad_id', '{"block": "zzkx"}'),
    pg_temp.filter(:'ad_id', '{"block": ["zzkx"], "remove": ["ZZKX"]}'),
    pg_temp.filter(:'ad_id', '{"block": ["zzkx"], "hold": ["zzkx"]}'),
    pg_temp.filter(:'ad_id', jsonb_build_object('block', jsonb_build_array(repeat('z', 61))))
  ],
  array_fill('kv:invalid'::text, array[8]),
  'a malformed patch, an empty term, a term twice or a too-long term is refused');
select is(pg_temp.terms(:'ad_id'), 'zzktwo:block:2', 'no refused patch changed the filter');
select is(
  array[
    pg_temp.as_account(:'x_id', $$select api.report('community',
      '00000000-0000-0000-0000-000000000000', 'spam')::text$$),
    pg_temp.as_account(:'ad_id', $$select api.act(jsonb_build_object('subject_type', 'community',
      'subject_id', '00000000-0000-0000-0000-000000000000'), 'hide', 'why')::text$$)
  ],
  array['kv:not_found', 'kv:not_found'],
  'the community subject cannot be reported or acted on');

-- Publishing a new rules version ------------------------------------------------------------

select identity.current_rules_version() as v \gset old_
select is(pg_temp.as_account(:'x_id', $$select api.publish_rules('member rules')$$),
  'kv:forbidden', 'a member cannot publish rules');
select is(pg_temp.as_account(:'m_id', $$select api.publish_rules('moderator rules')$$),
  'kv:forbidden', 'a moderator cannot publish rules');
select is(identity.current_rules_version(), :'old_v'::integer, 'no refused call published');

select is(pg_temp.as_account(:'ad_id', $$select api.publish_rules(E'Rule one.\nRule two.')$$),
  (:'old_v'::integer + 1)::text, 'an admin publishes the next version');
select is(
  (select row(body_en, body_fr, body_lou, published_by)::text
   from identity.rules_versions where version = :'old_v'::integer + 1),
  row(E'Rule one.\nRule two.', null::text, null::text, :'ad_id'::uuid)::text,
  'the English body is stored, with no other language');
select is(
  (select row(actor_account_id, scope_kind, subject_type, note)::text
   from moderation.actions where action = 'publish_rules'),
  row(:'ad_id'::uuid, 'global', 'community', 'version ' || (:'old_v'::integer + 1))::text,
  'publishing is logged with the version in the note');
select is(
  (select payload from kernel.domain_events where event_type = 'rules.published'
   order by id desc limit 1),
  jsonb_build_object('version', :'old_v'::integer + 1,
    'action_id', (select action_id from moderation.actions where action = 'publish_rules')),
  'rules.published carries the version and the action id');

select is(pg_temp.as_account(:'x_id', 'select row(state, rules_version_due)::text from api.get_gate()'),
  format('(active,%s)', :'old_v'::integer + 1),
  'the gate shows the rules step: the new version is due');
select is(pg_temp.post(:'x_id', 'still here'), 'kv:rules_not_accepted',
  'a member cannot post until they accept again');
select is(pg_temp.as_account(:'x_id', format('select api.accept_rules(%s)', :'old_v'::integer + 1)),
  'active', 'the member accepts the new version');
select is(pg_temp.post(:'x_id', 'back again'), 'published', 'and can post again');

select * from finish();
rollback;
