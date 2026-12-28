-- 0152 the community's rules, version 3: one clearer sentence.
--
-- "We won't tell the person who reported them" (0151) could be read two ways.
-- The new sentence is Logan's choice (2026-12-28). The other lines are unchanged.
--
-- Published versions are never edited, so this is a new version, and a member
-- who accepted an earlier one accepts it before posting, commenting or messaging.
-- It follows the text of 0151 alone: a project whose admin published their own
-- version keeps it.
insert into identity.rules_versions (version, body_en)
select 3, replace(
  r.body_en,
  $$We won't tell the person who reported them.$$,
  $$We won't tell the person you reported that it was you.$$)
from identity.rules_versions r
where r.version = 2
  and md5(r.body_en) = '062d9ce6d8fd03fdae4da4205e955653'
  and not exists (select from identity.rules_versions later where later.version > 2);
