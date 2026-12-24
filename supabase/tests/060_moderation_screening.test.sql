-- K49: asynchronous screening of posts and comments by the outside provider.
begin;
select plan(84);

create function pg_temp.as_account(account uuid, sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_member(account);
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

create function pg_temp.as_service(sql text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform tests.set_service();
  execute sql into result;
  perform tests.reset_role();
  return result;
exception when others then
  perform tests.reset_role();
  return sqlerrm;
end $$;

create function pg_temp.post(account uuid, body text, link text default null) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
       text => %L, link => %L)', actors.actor_of(account), body, link))
$$;

create function pg_temp.edit(account uuid, post uuid, body text, lang text default null)
returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select state from api.edit_post(post => %L, text => %L, content_language => %L)',
    post, body, lang))
$$;

create function pg_temp.comment(account uuid, post uuid, body text) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select comment_id::text from api.add_comment(post => %L, text => %L, acting_as => %L)',
    post, body, actors.actor_of(account)))
$$;

create function pg_temp.hash(body text) returns text language sql as $$
  select encode(sha256(convert_to(body, 'UTF8')), 'hex') $$;

-- What the server gets to screen: (text, hash), 'none', or the error.
create function pg_temp.subject(kind text, id uuid) returns text language sql as $$
  select coalesce(pg_temp.as_service(format(
    'select row(text, text_hash = encode(sha256(convert_to(text, ''UTF8'')), ''hex''))::text
     from api.screening_subject(%L, %L)', kind, id)), 'none')
$$;

-- Record a provider result as the server; returns the recorded state or the error.
create function pg_temp.screen(kind text, id uuid, hash text, outcome text,
                               categories jsonb default '[]') returns text
language sql as $$
  select pg_temp.as_service(format(
    'select api.record_screening(%L, %L, %L, %L)', kind, id, hash,
    jsonb_build_object('outcome', outcome, 'categories', categories, 'provider', 'fake')))
$$;

create function pg_temp.post_row(post uuid) returns text language sql as $$
  select row(state, screening_state)::text from content.posts where post_id = post $$;
create function pg_temp.comment_row(c uuid) returns text language sql as $$
  select row(state, screening_state)::text from content.comments where comment_id = c $$;

create function pg_temp.events(kind text, subject text) returns integer language sql as $$
  select count(*)::integer from kernel.domain_events
  where event_type = kind and subject in (payload ->> 'subject_id', payload ->> 'post_id',
                                          payload ->> 'comment_id')
$$;

-- Open cases on a subject, and their evidence rows.
create function pg_temp.queued(id uuid) returns text language sql as $$
  select row(count(distinct c.case_id), count(e.evidence_id))::text
  from moderation.cases c left join moderation.evidence e using (case_id)
  where c.subject_id = id and c.state = 'open'
$$;

-- Whether a member sees a post or comment through the visible views.
create function pg_temp.sees(account uuid, post uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select exists (select from content.posts_visible where post_id = %L)::text', post))
$$;
create function pg_temp.sees_comment(account uuid, c uuid) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select exists (select from content.comments_visible where comment_id = %L)::text', c))
$$;

-- People: an author, a reader, two low-trust-tier members.
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset r_
select tests.make_member() as id \gset l_
select tests.make_member() as id \gset s_
insert into moderation.sanctions (account_id, kind) values (:'l_id', 'warning'), (:'s_id', 'warning');
delete from kernel.config where key like 'moderation.limit\_%';

-- Who may call -------------------------------------------------------------------------
select ok(
  has_function_privilege('service_role', 'api.record_screening(text,uuid,text,jsonb)', 'execute')
  and has_function_privilege('service_role', 'api.screening_subject(text,uuid)', 'execute'),
  'the server may record screenings and read what to screen');
select ok(
  not has_function_privilege('authenticated', 'api.record_screening(text,uuid,text,jsonb)', 'execute')
  and not has_function_privilege('anon', 'api.record_screening(text,uuid,text,jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'api.screening_subject(text,uuid)', 'execute')
  and not has_function_privilege('anon', 'api.screening_subject(text,uuid)', 'execute'),
  'members and visitors may not');
select ok(
  not has_function_privilege('authenticated',
    'moderation.record_screening(text,uuid,text,jsonb)', 'execute'),
  'nor call the moderation function directly');
select is(
  pg_temp.as_account(:'a_id', format(
    'select api.record_screening(''post'', %L, %L, ''{"outcome": "pass"}'')',
    gen_random_uuid(), pg_temp.hash('x'))),
  'permission denied for function record_screening', 'a member''s call is refused');
select is(
  array(select type from moderation.screening_types order by type), array['comment', 'post'],
  'posts and comments are screened; nothing else (messages never are)');

-- Pass ----------------------------------------------------------------------------------
select pg_temp.post(:'a_id', 'Good morning everyone') as id \gset p1_
select is(pg_temp.post_row(:'p1_id'), '(published,pending)',
  'a standard account''s post shows at once and waits for screening');
select is(pg_temp.subject('post', :'p1_id'), '("Good morning everyone",t)',
  'the server gets the text and its hash');
select is(pg_temp.screen('post', :'p1_id', pg_temp.hash('Good morning everyone'), 'pass'),
  'passed', 'a pass is recorded');
select is(pg_temp.post_row(:'p1_id'), '(published,passed)', 'the post is marked passed');
select is(
  (select row(payload ->> 'subject_type', payload ->> 'state', payload ? 'text')::text
   from kernel.domain_events
   where event_type = 'screening.completed' and payload ->> 'subject_id' = :'p1_id'),
  '(post,passed,f)', 'screening.completed carries ids and the state, not text');
select is(pg_temp.subject('post', :'p1_id'), 'none', 'a passed text is not screened again');
select is(pg_temp.screen('post', :'p1_id', pg_temp.hash('Good morning everyone'), 'pass'),
  'passed', 'recording the same result again is accepted');
select is(pg_temp.events('screening.completed', :'p1_id'), 1, 'and changes nothing');

-- A standard account's language-only edit, or an edit back to screened text, keeps or
-- takes back the earlier answer.
select pg_temp.edit(:'a_id', :'p1_id', null, 'fr') as out \gset ignored_
select is(pg_temp.post_row(:'p1_id'), '(published,passed)', 'a language-only edit stays passed');
select pg_temp.edit(:'a_id', :'p1_id', 'Good evening everyone') as out \gset ignored_
select pg_temp.edit(:'a_id', :'p1_id', 'Good morning everyone') as out \gset ignored_
select is(pg_temp.post_row(:'p1_id'), '(published,pending)', 'an edit waits for screening');
select is(pg_temp.subject('post', :'p1_id'), 'none',
  'back to text that already passed, there is nothing to send');
select is(pg_temp.post_row(:'p1_id'), '(published,passed)', 'and the earlier pass applies again');

-- Flag ----------------------------------------------------------------------------------
select pg_temp.post(:'a_id', 'Something the provider flags') as id \gset p2_
select is(pg_temp.sees(:'r_id', :'p2_id'), 'true', 'before screening others see the post');
select is(
  pg_temp.screen('post', :'p2_id', pg_temp.hash('Something the provider flags'), 'flag',
                 '["harassment", "Not A Category!"]'),
  'flagged', 'a flag is recorded');
select is(pg_temp.post_row(:'p2_id'), '(published,flagged)', 'the post is marked flagged');
select is(pg_temp.sees(:'r_id', :'p2_id'), 'false', 'a flagged post leaves others'' timelines');
select is(pg_temp.sees(:'a_id', :'p2_id'), 'false',
  'and, being hidden, its author''s too (visible_to hides it from everyone)');
select ok(moderation.is_hidden('post', :'p2_id'), 'it is hidden through hidden_subjects');
select is(
  (select row(scope_kind, state)::text from moderation.cases
   where subject_type = 'post' and subject_id = :'p2_id'),
  '(global,open)', 'an open case puts it in the queue');
select is(
  (select e.snapshot ->> 'text' from moderation.evidence e
   join moderation.cases c using (case_id) where c.subject_id = :'p2_id'),
  'Something the provider flags', 'the case keeps the text as evidence');
select is(
  (select result -> 'categories' from moderation.screenings where subject_id = :'p2_id'),
  '["harassment"]'::jsonb, 'the result keeps clean category names only');
select is(
  (select row(payload ->> 'subject_type', payload -> 'recipients' -> 0 ->> 'account',
              payload ->> 'case_id' is not null, payload ? 'text')::text
   from kernel.domain_events
   where event_type = 'content.hidden' and payload ->> 'subject_id' = :'p2_id'),
  row('post', :'a_id', true, false)::text, 'content.hidden tells the author, by id');
select is(
  array[(select count(*)::integer from kernel.domain_events e join moderation.cases c
          on c.case_id::text = e.payload ->> 'case_id'
          where e.event_type = 'case.opened' and c.subject_id = :'p2_id'),
        pg_temp.events('screening.completed', :'p2_id')],
  array[1, 1], 'case.opened and screening.completed go out once');
select is(
  pg_temp.screen('post', :'p2_id', pg_temp.hash('Something the provider flags'), 'flag'),
  'flagged', 'the same flag again is accepted');
select is(
  pg_temp.screen('post', :'p2_id', pg_temp.hash('Something the provider flags'), 'pass'),
  'flagged', 'a later pass for the same text does not undo a flag');
select is(
  array[pg_temp.events('content.hidden', :'p2_id'), pg_temp.events('screening.completed', :'p2_id'),
        (select count(*)::integer from moderation.cases where subject_id = :'p2_id')],
  array[1, 1, 1], 'and neither adds events or cases');

-- A flag joins a case a report already opened.
select pg_temp.post(:'a_id', 'Reported first') as id \gset p3_
select pg_temp.as_account(:'r_id', format(
  'select api.report(''post'', %L, ''spam'')::text', :'p3_id')) as out \gset ignored_
select is(pg_temp.screen('post', :'p3_id', pg_temp.hash('Reported first'), 'flag'), 'flagged',
  'a reported post is flagged');
select is(pg_temp.queued(:'p3_id'), '(1,2)', 'it joins the open case and adds its evidence');

-- Outage --------------------------------------------------------------------------------
select pg_temp.post(:'a_id', 'While the provider is down') as id \gset p4_
select is(pg_temp.screen('post', :'p4_id', pg_temp.hash('While the provider is down'), 'error'),
  'error', 'an error is recorded');
select is(
  array[pg_temp.post_row(:'p4_id'), pg_temp.sees(:'r_id', :'p4_id')],
  array['(published,error)', 'true'], 'and leaves the post where it was');
select is(pg_temp.subject('post', :'p4_id'), '("While the provider is down",t)',
  'a post in error is screened again');
select is(pg_temp.screen('post', :'p4_id', pg_temp.hash('While the provider is down'), 'pass'),
  'passed', 'and a later pass is recorded');

-- Stale results -------------------------------------------------------------------------
select pg_temp.post(:'a_id', 'First words') as id \gset p5_
select pg_temp.edit(:'a_id', :'p5_id', 'Second words') as out \gset ignored_
select is(pg_temp.screen('post', :'p5_id', pg_temp.hash('First words'), 'flag'), 'stale',
  'a result for text the post no longer has is ignored');
select is(
  array[pg_temp.post_row(:'p5_id'), pg_temp.sees(:'r_id', :'p5_id'),
        pg_temp.events('screening.completed', :'p5_id')::text],
  array['(published,pending)', 'true', '0'], 'and changes nothing');

-- Low trust tier ------------------------------------------------------------------------
select pg_temp.post(:'l_id', 'Hello from a low trust account') as id \gset lp_
select is(array[pg_temp.post_row(:'lp_id'), pg_temp.sees(:'r_id', :'lp_id'),
                pg_temp.sees(:'l_id', :'lp_id')],
  array['(held,pending)', 'false', 'true'], 'a low-trust-tier post is held; only its author sees it');
select is(
  pg_temp.screen('post', :'lp_id', pg_temp.hash('Hello from a low trust account'), 'error'),
  'error', 'an outage is recorded');
select is(pg_temp.post_row(:'lp_id'), '(held,error)', 'and keeps it held');
select is(pg_temp.screen('post', :'lp_id', pg_temp.hash('Hello from a low trust account'), 'pass'),
  'passed', 'a pass is recorded');
select is(array[pg_temp.post_row(:'lp_id'), pg_temp.sees(:'r_id', :'lp_id')],
  array['(published,passed)', 'true'], 'a pass releases it to everyone');
select is(
  (select array_agg(payload ->> 'state' order by id) from kernel.domain_events
   where event_type = 'post.published' and payload ->> 'post_id' = :'lp_id'),
  array['held', 'published'], 'and post.published goes out again, now published');
select is(pg_temp.subject('post', :'lp_id'), 'none',
  'screening that publish event again sends nothing');
select is(pg_temp.events('post.published', :'lp_id'), 2, 'and emits nothing more');

-- A language-only edit holds it again (low trust tier); the earlier pass releases it.
select is(pg_temp.edit(:'l_id', :'lp_id', null, 'fr'), 'held', 'a language-only edit holds it');
select is(pg_temp.post_row(:'lp_id'), '(held,passed)', 'with the text''s pass kept');
select is(pg_temp.subject('post', :'lp_id'), 'none', 'there is nothing to send');
select is(pg_temp.post_row(:'lp_id'), '(published,passed)', 'and the pass releases it again');

-- Edited A, B, then back to A before B is screened.
select pg_temp.post(:'l_id', 'Version A') as id \gset ab_
select pg_temp.screen('post', :'ab_id', pg_temp.hash('Version A'), 'pass') as out \gset ignored_
select pg_temp.edit(:'l_id', :'ab_id', 'Version B') as out \gset ignored_
select pg_temp.edit(:'l_id', :'ab_id', 'Version A') as out \gset ignored_
select is(pg_temp.post_row(:'ab_id'), '(held,pending)', 'edited away and back, the post is held');
select is(pg_temp.screen('post', :'ab_id', pg_temp.hash('Version A'), 'pass'), 'passed',
  'a repeated pass for the current text is accepted');
select is(pg_temp.post_row(:'ab_id'), '(published,passed)', 'and releases it');

select pg_temp.post(:'l_id', 'Low trust and flagged') as id \gset lf_
select is(pg_temp.screen('post', :'lf_id', pg_temp.hash('Low trust and flagged'), 'flag'),
  'flagged', 'a held post can be flagged');
select is(
  array[pg_temp.post_row(:'lf_id'), pg_temp.sees(:'l_id', :'lf_id'),
        (select state from moderation.cases where subject_id = :'lf_id')],
  array['(held,flagged)', 'false', 'open'], 'it stays held, is hidden and goes to the queue');

-- An author suspended before the pass stays held, for a moderator.
select pg_temp.post(:'s_id', 'Written before a suspension') as id \gset sp_
insert into moderation.sanctions (account_id, kind, until)
values (:'s_id', 'suspension', now() + interval '1 day');
select is(pg_temp.screen('post', :'sp_id', pg_temp.hash('Written before a suspension'), 'pass'),
  'passed', 'a pass for a suspended author is recorded');
select is(array[pg_temp.post_row(:'sp_id'), pg_temp.events('post.published', :'sp_id')::text,
                pg_temp.queued(:'sp_id')],
  array['(held,passed)', '1', '(1,1)'], 'but does not release the post; a moderator gets a case');

-- A word-filter hold is for a moderator, not for screening.
insert into moderation.word_filter (term, list) values ('zzheld', 'hold');
select pg_temp.post(:'a_id', 'zzheld words') as id \gset hp_
select is(pg_temp.screen('post', :'hp_id', pg_temp.hash('zzheld words'), 'pass'), 'passed',
  'a post held for a word is screened');
select is(array[pg_temp.post_row(:'hp_id'), pg_temp.queued(:'hp_id')],
  array['(held,passed)', '(1,1)'], 'but a pass does not release it; it has its case already');

-- Nothing the provider can read ---------------------------------------------------------
select pg_temp.post(:'l_id', null, 'https://example.org/a') as id \gset ln_
select is(pg_temp.subject('post', :'ln_id'), 'none', 'a post with no text is not sent');
select is(array[pg_temp.post_row(:'ln_id'), pg_temp.queued(:'ln_id')],
  array['(held,skipped)', '(1,1)'], 'held, it is marked skipped and goes to a moderator');
select is(
  (select row(state, result ->> 'reason')::text from moderation.screenings
   where subject_id = :'ln_id'),
  '(skipped,no_text)', 'the screening says why');
select is(array[pg_temp.subject('post', :'ln_id'), pg_temp.queued(:'ln_id')],
  array['none', '(1,1)'], 'asked again, nothing more happens');
select pg_temp.post(:'a_id', null, 'https://example.org/b') as id \gset an_
select is(array[pg_temp.subject('post', :'an_id'), pg_temp.post_row(:'an_id'),
                pg_temp.queued(:'an_id')],
  array['none', '(published,skipped)', '(0,0)'], 'published, it is only marked skipped');
select pg_temp.post(:'l_id', 'Text the provider refuses') as id \gset lr_
select is(pg_temp.screen('post', :'lr_id', pg_temp.hash('Text the provider refuses'), 'skip'),
  'skipped', 'text the provider will not take is recorded as skipped');
select is(array[pg_temp.post_row(:'lr_id'), pg_temp.queued(:'lr_id')],
  array['(held,skipped)', '(1,1)'], 'and, held, goes to a moderator; never passed');

-- Held again after an earlier skip, or flagged and held after its case closed: a moderator
-- gets a case.
select tests.make_member() as id \gset m_
select pg_temp.post(:'m_id', null, 'https://example.org/c') as id \gset mn_
select pg_temp.post(:'m_id', 'Refused while standard') as id \gset mr_
select pg_temp.subject('post', :'mn_id') as out \gset ignored_
select pg_temp.screen('post', :'mr_id', pg_temp.hash('Refused while standard'), 'skip') as out \gset ignored_
insert into moderation.sanctions (account_id, kind) values (:'m_id', 'warning');
select pg_temp.edit(:'m_id', :'mn_id', null, 'fr') as out \gset ignored_
select pg_temp.edit(:'m_id', :'mr_id', null, 'fr') as out \gset ignored_
select is(array[pg_temp.post_row(:'mn_id'), pg_temp.post_row(:'mr_id')],
  array['(held,skipped)', '(held,skipped)'], 'after a sanction, a language-only edit holds them');
select is(array[pg_temp.subject('post', :'mn_id'), pg_temp.queued(:'mn_id'),
                pg_temp.subject('post', :'mr_id'), pg_temp.queued(:'mr_id')],
  array['none', '(1,1)', 'none', '(1,1)'], 'and the earlier skip sends them to a moderator');
update moderation.cases set state = 'dismissed', closed_at = now() where subject_id = :'lf_id';
select is(array[pg_temp.subject('post', :'lf_id'), pg_temp.queued(:'lf_id')],
  array['none', '(1,1)'], 'a flag applied again to a post still held opens a new case');

-- Comments ------------------------------------------------------------------------------
select pg_temp.comment(:'l_id', :'p1_id', 'A low trust comment') as id \gset lc_
select is(pg_temp.comment_row(:'lc_id'), '(held,pending)', 'a low-trust-tier comment is held');
select is(pg_temp.subject('comment', :'lc_id'), '("A low trust comment",t)',
  'the server gets a comment''s text');
select is(pg_temp.screen('comment', :'lc_id', pg_temp.hash('A low trust comment'), 'pass'),
  'passed', 'a pass on a comment is recorded');
select is(array[pg_temp.comment_row(:'lc_id'), pg_temp.sees_comment(:'r_id', :'lc_id')],
  array['(published,passed)', 'true'], 'and releases the comment');
select is(
  (select payload -> 'recipients' -> 0 ->> 'account' from kernel.domain_events
   where event_type = 'comment.created' and payload ->> 'comment_id' = :'lc_id'
     and payload ->> 'state' = 'published'),
  :'a_id', 'comment.created goes out again, now telling the post''s author');

-- A released comment tells no one when its post went away or its author was blocked.
select pg_temp.comment(:'l_id', :'p1_id', 'Then the author blocked me') as id \gset bc_
select pg_temp.post(:'a_id', 'Soon deleted') as id \gset dp_
select pg_temp.comment(:'l_id', :'dp_id', 'On a post that goes away') as id \gset dc_
select pg_temp.as_account(:'a_id', format('select api.block(%L)::text', actors.actor_of(:'l_id'))) as out \gset ignored_
select pg_temp.as_account(:'a_id', format('select api.delete_post(%L)::text', :'dp_id')) as out \gset ignored_
select pg_temp.screen('comment', :'bc_id', pg_temp.hash('Then the author blocked me'), 'pass') as out \gset ignored_
select pg_temp.screen('comment', :'dc_id', pg_temp.hash('On a post that goes away'), 'pass') as out \gset ignored_
select is(
  (select array_agg(payload -> 'recipients' order by id) from kernel.domain_events
   where event_type = 'comment.created' and payload ->> 'comment_id' in (:'bc_id', :'dc_id')
     and payload ->> 'state' = 'published'),
  array['[]'::jsonb, '[]'::jsonb], 'its comment.created has no recipients');

select pg_temp.comment(:'r_id', :'p1_id', 'A flagged comment') as id \gset fc_
select is(pg_temp.screen('comment', :'fc_id', pg_temp.hash('A flagged comment'), 'flag'),
  'flagged', 'a flag on a comment is recorded');
select is(
  array[pg_temp.sees_comment(:'a_id', :'fc_id'), pg_temp.queued(:'fc_id'),
        pg_temp.events('content.hidden', :'fc_id')::text],
  array['false', '(1,1)', '1'], 'the comment is hidden and goes to the queue');

-- Refusals and nothing to screen --------------------------------------------------------
select is(
  array[pg_temp.screen('profile', actors.actor_of(:'a_id'), pg_temp.hash('x'), 'flag'),
        pg_temp.screen('message', gen_random_uuid(), pg_temp.hash('x'), 'flag'),
        pg_temp.subject('message', gen_random_uuid())],
  array['kv:invalid', 'kv:invalid', 'kv:invalid'],
  'a subject type that is not screened is refused');
select is(pg_temp.screen('post', :'p1_id', pg_temp.hash('Good morning everyone'), 'maybe'),
  'kv:invalid', 'an unknown outcome is refused');
select content.publish_subject_post(actors.upsert_organization('test', 'p1', 'Page One'),
  'article', gen_random_uuid(), '{}'::jsonb, 'en') as id \gset sub_
select pg_temp.as_account(:'a_id', format('select api.delete_post(%L)::text', :'p4_id')) as out \gset ignored_
select is(
  array[pg_temp.subject('post', :'sub_id'), pg_temp.subject('post', :'p4_id'),
        pg_temp.subject('post', gen_random_uuid())],
  array['none', 'none', 'none'],
  'a source''s subject post, a deleted post and a missing one have nothing to screen');
select is(
  array[pg_temp.queued(:'sub_id'), pg_temp.post_row(:'sub_id')],
  array['(0,0)', '(published,skipped)'], 'and go to no one');
select is(pg_temp.screen('post', :'p4_id', pg_temp.hash('While the provider is down'), 'flag'),
  'stale', 'a result for a deleted post is ignored');
update kernel.config set value = '60000' where key = 'moderation.screening_timeout_ms';
select pg_temp.as_service(format('select timeout_ms::text from api.screening_subject(''post'', %L)',
  :'p5_id')) as high \gset
update kernel.config set value = '10' where key = 'moderation.screening_timeout_ms';
select is(array[:'high', pg_temp.as_service(format(
    'select timeout_ms::text from api.screening_subject(''post'', %L)', :'p5_id'))],
  array['20000', '1000'], 'the provider time limit is kept between 1 and 20 seconds');

select * from finish();
rollback;
