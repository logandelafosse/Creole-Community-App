---
name: add-subject-type
description: Use when moderation must act on a new kind of thing (post, comment, profile, message, event). Registers it instead of importing upward.
---

# Add a subject type

1. In the owning module's migration, insert a row in `moderation.subject_types` with its `snapshot_fn`, `set_hidden_fn`, `scope_fn`, and `owner_fn`.
2. Each function lives in the owning module's schema and takes the subject ID.
3. If the subject lives inside a group, its `scope_fn` returns the group scope so organizers can act on it.
4. Add pgTAP tests: snapshot survives deletion of the subject; hide and restore change visibility; scope is correct.

## Before reporting done

Run `npm run db:test`. Using a subject type that is not registered is a blocking review finding.
