-- 0151 the community's rules: version 2 replaces the placeholder text of 0008.
--
-- The text is Logan's (2026-12-27), in English only. Everyone reads it at the
-- rules step of sign-up, and a member who accepted version 1 accepts it again
-- before posting, commenting or messaging. The rest is as in 0008: later
-- versions are published on the admin screen (api.publish_rules).
--
-- Only the placeholder is replaced: a project where an admin has already
-- published a version keeps that one. Like version 1 it has no publisher, no
-- moderation log row and no event (nothing reads rules.published).
insert into identity.rules_versions (version, body_en)
select 2, $rules$Welcome to Nouzòt, a place for people connected to Louisiana Creole language and culture. By taking part, you agree to these rules.

1. Be kind. Disagree with ideas, but don't attack people.
2. No harassment, hate or threats. That includes insults about someone's race, origin, religion, disability, gender or sexuality.
3. Learners and speakers of every level are welcome. Don't mock how someone speaks or spells. If you correct someone, do it kindly.
4. Please do not use AI-assisted writing in any of our languages. It's better to write unknown words in English or ask for help than to use AI-generated translations.
5. Respect privacy. Don't share someone's private messages, address, phone number or photos without their OK.
6. No sexual content and no graphic violence.
7. Be yourself. Don't pretend to be another person or an organization.
8. Be honest. Don't post things you know are false.
9. No spam. Share your events and your work, but don't post the same thing again and again.
10. Share only what you have the right to share, and credit the people who made it.
11. Nouzòt is for adults, 18 and over.

If you see something that breaks these rules, report it. We won't tell the person who reported them. Moderators may hide a post, give a warning, or suspend or close an account.$rules$
where not exists (select from identity.rules_versions r where r.version > 1);
