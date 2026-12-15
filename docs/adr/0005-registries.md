# 0005: Registries for lower modules

Status: accepted

Moderation hides content, snapshots evidence, and checks group authority without importing content or groups. Higher modules register functions in `moderation.subject_types` and `moderation.scopes` in their own migrations.

Why: keeps layers strict while letting a lower module act on higher-layer data.

Consequence: using a subject type or scope that is not registered is a blocking review finding.
