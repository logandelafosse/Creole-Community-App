-- K49: posts and comments record why they are held, ahead of screening.
begin;
select plan(17);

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

create function pg_temp.post(account uuid, body text) returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select post_id::text from api.create_post(acting_as => %L, content_language => ''en'',
       text => %L)', actors.actor_of(account), body))
$$;

create function pg_temp.comment(account uuid, post uuid, body text) returns text
language sql as $$
  select pg_temp.as_account(account, format(
    'select comment_id::text from api.add_comment(post => %L, text => %L, acting_as => %L)',
    post, body, actors.actor_of(account)))
$$;

create function pg_temp.edit(account uuid, post uuid, body text, lang text default null)
returns text language sql as $$
  select pg_temp.as_account(account, format(
    'select state from api.edit_post(post => %L, text => %L, content_language => %L)',
    post, body, lang))
$$;

-- (state, hold_reason, screening_state)
create function pg_temp.post_row(post uuid) returns text language sql as $$
  select row(state, hold_reason, screening_state)::text from content.posts where post_id = post $$;
create function pg_temp.comment_row(c uuid) returns text language sql as $$
  select row(state, hold_reason, screening_state)::text from content.comments where comment_id = c $$;

-- A standard member and a low-trust-tier member; one held word.
select tests.make_member() as id \gset a_
select tests.make_member() as id \gset l_
insert into moderation.sanctions (account_id, kind) values (:'l_id', 'warning');
insert into moderation.word_filter (term, list) values ('zzheld', 'hold');

-- Posts ----------------------------------------------------------------------------------
select pg_temp.post(:'a_id', 'Plain words') as id \gset p_
select pg_temp.post(:'l_id', 'Low trust words') as id \gset lp_
select pg_temp.post(:'a_id', 'zzheld words') as id \gset hp_
select pg_temp.post(:'l_id', 'zzheld from a low trust account') as id \gset lh_
select is(pg_temp.post_row(:'p_id'), '(published,,pending)',
  'a published post has no hold reason and waits for screening');
select is(pg_temp.post_row(:'lp_id'), '(held,held_for_review,pending)',
  'a low-trust-tier post is held for review');
select is(pg_temp.post_row(:'hp_id'), '(held,held_term,pending)', 'a held word holds for a moderator');
select is(pg_temp.post_row(:'lh_id'), '(held,held_term,pending)',
  'the word filter wins over the trust tier');

-- Comments -------------------------------------------------------------------------------
select is(pg_temp.comment_row(pg_temp.comment(:'a_id', :'p_id', 'A plain comment')::uuid),
  '(published,,pending)', 'a published comment has no hold reason and waits for screening');
select is(pg_temp.comment_row(pg_temp.comment(:'l_id', :'p_id', 'A low trust comment')::uuid),
  '(held,held_for_review,pending)', 'a low-trust-tier comment is held for review');
select is(pg_temp.comment_row(pg_temp.comment(:'a_id', :'p_id', 'zzheld comment')::uuid),
  '(held,held_term,pending)', 'a comment with a held word is held for a moderator');

-- Edits ----------------------------------------------------------------------------------
update content.posts set screening_state = 'passed' where post_id = :'p_id';
select is(pg_temp.edit(:'a_id', :'p_id', null, 'fr'), 'published', 'a language-only edit is saved');
select is(pg_temp.post_row(:'p_id'), '(published,,passed)',
  'and keeps the screening state: the text did not change');
select is(pg_temp.edit(:'a_id', :'p_id', 'Plain words, edited'), 'published', 'a text edit is saved');
select is(pg_temp.post_row(:'p_id'), '(published,,pending)', 'and waits for screening again');
select is(pg_temp.edit(:'l_id', :'lp_id', 'Low trust words, edited'), 'held',
  'a low-trust-tier edit stays held');
select is(pg_temp.post_row(:'lp_id'), '(held,held_for_review,pending)', 'still held for review');
select is(pg_temp.edit(:'a_id', :'hp_id', 'Clean words now'), 'held',
  'removing a held word does not lift the hold');
select is(pg_temp.post_row(:'hp_id'), '(held,held_term,pending)', 'a word hold stays a word hold');
select is(pg_temp.edit(:'l_id', :'lp_id', 'now zzheld'), 'held', 'a held word added later');
select is(pg_temp.post_row(:'lp_id'), '(held,held_term,pending)', 'turns the hold into a word hold');

select * from finish();
rollback;
