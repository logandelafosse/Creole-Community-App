# 0005: Registries for lower modules

Status: accepted

Moderation hides content, snapshots evidence, and checks group authority without importing content or groups. Higher modules register functions in `moderation.subject_types` and `moderation.scopes` in their own migrations.

Why: keeps layers strict while letting a lower module act on higher-layer data.

Consequence: using a subject type or scope that is not registered is a blocking review finding.

The same pattern runs the account purge (K97): each module registers its `purge_account(account)` in `kernel.purge_steps` with a sort order, top layer down (architecture 3.7), and `kernel.purge_account` runs them in that order in one transaction. `media.referrers` lists the columns that name media, so `media.purge_account` clears them without knowing the higher modules. The purge covers every module schema and, in `auth`, the user row and the audit log rows that name the account (`identity.purge_account`). The `storage` schema is not touched by SQL: every object of an account lives under `<account_id>/` in its buckets, and the delete-account Edge Function (K98) removes that folder.
