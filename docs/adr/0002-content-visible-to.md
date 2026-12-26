# 0002: One visibility predicate

Status: accepted

`content.visible_to(viewer, post)` decides who sees a post: post state, author status, `graph.hidden_between`, `moderation.is_hidden`, and `groups.can_view`. The view `content.posts_visible` applies it. Timelines, post detail, deep links, profile lists, and notifications read posts through that view only.

Why: private groups, blocks, and hidden content stay correct only if one function decides.

Consequence: moderators read reported content through evidence snapshots, not through an exception in the predicate.

Amended December 2026 (migration 0100): a block that the author made doesn't hide the post from moderators, admins, or the organizers of the post's group, so the people who look after a space see what everyone else in it sees. The rule is one function, `groups.sees_past_block`, that the predicate calls after `graph.hidden_between` says the two are hidden from each other. It isn't an exception for moderation: hidden, held, and deleted posts and private groups stay as above, and a block or mute that the viewer made still counts.
