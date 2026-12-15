# K20: should each PR get its own hosted database?

Date: 2026-12-15. Status: comparison done; Logan's choice pending (see ADR 0011).

## Short answer

Not yet. Keep two hosted projects (dev and prod) and test every PR in the pgTAP container. Revisit when Maestro end-to-end runs need a real backend per PR, or when Storage or Edge Function behaviour starts slipping past the container tests.

## Options

| | A. Supabase preview branches | B. Shared dev project only | C. Scripted preview project |
| --- | --- | --- | --- |
| What it is | Supabase builds a branch per PR from the repo's migrations (GitHub integration) and deletes it when the PR closes. | PRs run against the container in CI; dev is the one shared hosted test bed. | A script creates a hosted project per PR and deletes it after. |
| Cost | Pay per use on top of the plan; a Micro branch starts at $0.01344 per hour plus egress and disk. Needs a paid organization in practice. | No extra cost. | A full project each time; the most expensive and slowest. |
| Setup time | Connect the GitHub integration, a seed file, branch secrets. About a day. | Done (K16, K19). | Several days of scripting plus cleanup jobs. |
| Edge Functions | Deployed to the branch. | Tested with fakes in the `functions` job (K22); real calls only on dev. | Deployed per project. |
| Storage | Settings copied, objects not. | Policies covered by app and function tests; real buckets only on dev. | Full. |
| Secrets | Auth and provider secrets get placeholders; real ones set as branch secrets. | Only dev and prod hold secrets. | Every preview needs its own secrets: the riskiest option. |
| Maestro runs | Each PR's app build could point at its branch. | Maestro runs against dev after merge, or against local fakes. | Same as A, slower. |

## Recommendation

B now. It costs nothing, needs no new secrets, and the `db` job already builds the schema from zero on every PR. Choose A later if end-to-end tests per PR become worth the per-hour cost; it would be a follow-up issue that adds the branch step to CI.

## Sources

- [Supabase branching overview](https://supabase.com/docs/guides/deployment/branching/overview): branches are built from migrations, start without data, copy Edge Functions and settings, and use placeholder secrets.
- [Manage Branching usage](https://supabase.com/docs/guides/platform/manage-your-usage/branching): no fixed fee; Micro compute from $0.01344 per hour plus egress and disk.
