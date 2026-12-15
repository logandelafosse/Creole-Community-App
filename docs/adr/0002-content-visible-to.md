# 0002: One visibility predicate

Status: accepted

`content.visible_to(viewer, post)` decides who sees a post: post state, author status, `graph.hidden_between`, `moderation.is_hidden`, and `groups.can_view`. The view `content.posts_visible` applies it. Timelines, post detail, deep links, profile lists, and notifications read posts through that view only.

Why: private groups, blocks, and hidden content stay correct only if one function decides.

Consequence: moderators read reported content through evidence snapshots, not through an exception in the predicate.
