-- Seeds feed, comment and messaging volume for query-plan checks (K102).
-- Included by supabase/tests/102_query_plans.test.sql (small volume) and
-- scripts/db/perf-baseline.sql (launch-sized volume). Run inside a
-- transaction that rolls back; needs the tests helpers (supabase/tests/_helpers.sql).
--
-- psql variables in: n_members, n_posts, n_groups, n_comments, n_convs,
-- viewer_convs, msgs_per_conv. Keep n_convs - viewer_convs below n_members / 2.
-- psql variables out: v_id (the viewer's account), hot_post (a public post
-- with a fifth of the comments), conv_id (one of the viewer's conversations).
-- English placeholder text only.

create temp table seed_members as
select i, tests.make_member() as account_id, null::uuid as actor_id
from generate_series(0, :n_members - 1) i;
update seed_members set actor_id = actors.actor_of(account_id);
create unique index on seed_members (i);
select account_id as v_id from seed_members where i = 0 \gset

-- Groups, half of them private; every member joins one.
create temp table seed_groups as
select g, null::uuid as group_id from generate_series(0, :n_groups - 1) g;
with made as (
  insert into groups.groups (name, visibility, join_policy)
  select 'Seed group ' || g, case when g % 2 = 0 then 'public' else 'private' end,
         case when g % 2 = 0 then 'open' else 'approval' end
  from seed_groups order by g
  returning group_id, name)
update seed_groups s set group_id = made.group_id
from made where made.name = 'Seed group ' || s.g;
insert into groups.memberships (group_id, actor_id, role)
select g.group_id, m.actor_id, case when m.i < :n_groups then 'owner' else 'member' end
from seed_members m join seed_groups g on g.g = m.i % :n_groups;

-- The viewer follows 50 members.
insert into graph.follows (follower_actor_id, followee_actor_id)
select v.actor_id, m.actor_id from seed_members v, seed_members m
where v.i = 0 and m.i between 1 and 50;

-- Posts over 30 days, one in five in a group.
insert into content.posts (author_actor_id, account_id, text, group_id, content_language, created_at)
select m.actor_id, m.account_id, 'seed post',
       case when p % 5 = 0 then g.group_id end, 'en',
       '2026-12-17 00:00Z'::timestamptz - p * (interval '30 days' / :n_posts)
from generate_series(1, :n_posts) p
join seed_members m on m.i = p % :n_members
join seed_groups g on g.g = m.i % :n_groups;

-- The hot post: newest, public, by member 1.
insert into content.posts (author_actor_id, account_id, text, content_language, created_at)
select actor_id, account_id, 'hot post', 'en', '2026-12-17 01:00Z' from seed_members where i = 1
returning post_id as hot_post \gset

-- Comments: a fifth on the hot post, the rest on the 1,000 newest posts.
create temp table seed_recent as
select row_number() over (order by created_at desc) - 1 as r, post_id
from content.posts where text = 'seed post' and group_id is null
order by created_at desc limit 1000;
insert into content.comments (post_id, author_actor_id, account_id, text, created_at)
select case when c % 5 = 0 then :'hot_post'::uuid else r.post_id end, m.actor_id, m.account_id,
       'seed comment', '2026-12-17 01:00Z'::timestamptz + c * interval '1 second'
from generate_series(1, :n_comments) c
join seed_members m on m.i = c % :n_members
join seed_recent r on r.r = c % (select count(*) from seed_recent);

-- Direct conversations: the viewer with members 1..viewer_convs, the rest
-- between other members. Realtime sends are off while seeding.
create temp table seed_convs as
select k,
       case when k < :viewer_convs then 0 else k % (:n_members - 1) + 1 end as a,
       case when k < :viewer_convs then k + 1
            else (k % (:n_members - 1) + :n_members / 2) % (:n_members - 1) + 1 end as b,
       null::uuid as conversation_id
from generate_series(0, :n_convs - 1) k;
alter table seed_convs add column pair uuid[];
update seed_convs s set pair = array[least(ma.actor_id, mb.actor_id), greatest(ma.actor_id, mb.actor_id)]
from seed_members ma, seed_members mb where ma.i = s.a and mb.i = s.b;
with made as (
  insert into messaging.conversations (kind, direct_pair)
  select 'direct', pair from seed_convs
  returning conversation_id, direct_pair)
update seed_convs s set conversation_id = made.conversation_id
from made where made.direct_pair = s.pair;
insert into messaging.participants (conversation_id, actor_id, joined_at)
select s.conversation_id, m.actor_id, '2026-11-01Z'
from seed_convs s join seed_members m on m.i in (s.a, s.b);
alter table messaging.messages disable trigger messages_broadcast;
insert into messaging.messages (conversation_id, sender_actor_id, text, created_at)
select s.conversation_id, m.actor_id, 'seed message',
       '2026-12-01Z'::timestamptz + (n * :n_convs + s.k) * interval '1 second'
from seed_convs s cross join generate_series(1, :msgs_per_conv) n
join seed_members m on m.i = case when n % 2 = 0 then s.a else s.b end;
alter table messaging.messages enable trigger messages_broadcast;
select conversation_id as conv_id from seed_convs where k = 0 \gset

set local default_statistics_target = 500;
analyze content.posts, content.comments, content.reactions, actors.actors, graph.follows,
  graph.blocks, graph.mutes, groups.groups, groups.memberships, moderation.hidden_subjects,
  messaging.conversations, messaging.participants, messaging.messages, messaging.read_cursors;
