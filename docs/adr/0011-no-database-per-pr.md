# 0011: No hosted database per PR (for now)

Status: proposed (plan default, waiting for Logan to confirm)

There are two hosted Supabase projects, dev and prod. Pull requests are tested in the pgTAP container (`db` job); there are no Supabase preview branches.

Why: the K20 comparison (`docs/spikes/k20-database-per-pr.md`) found per-PR branches cost money per hour and need branch secrets, while the container already builds the schema from zero on every PR.

Consequence: Storage, Realtime and real Edge Function calls are first exercised on dev after merge. Revisit when Maestro runs need a per-PR backend; that would be a follow-up issue adding branches to CI.
