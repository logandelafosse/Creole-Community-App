-- 0086 Spanish as a content language: es joins en, fr and lou as the language
-- an author puts on a post (0019) or on an event's announcing post (0046).
-- create_post, edit_post and create_event take the language as given and turn
-- this check's refusal into kv:invalid, so only the check changes. The lists
-- for outside sources (0042, 0045, 0054) stay as they are: no source publishes
-- in Spanish, and a new one would need its own mapping.

alter table content.posts drop constraint posts_content_language_check;
alter table content.posts add constraint posts_content_language_check
  check (content_language in ('en', 'fr', 'lou', 'es'));
