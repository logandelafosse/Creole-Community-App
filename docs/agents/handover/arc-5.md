# Arc 5 handover

Written by the Arc 5 coordinator. Read with `AGENTS.md` and Arc 6's issues. Named agents were not loaded in that session; general-purpose agents followed `.claude/agents/*.md`.

## Merged

- K44 #54 #55; K45 #56; K46 #57 #58; K47 #59; K48 #60–#62; K49 #63–#68; K50 #69–#71
- K52 #72–#74; K53 #77 #78 #80 #81; K54 #82–#87; K55 #89–#92; K56 #93 #94; K58 #95 #96; K59 #97 #98; K61 #99
- Decisions K51, K57, K60, K62 use the milestones.md defaults (no PR).

## Open or deferred

- K63 link site: waits on the owner's domain, app name and static host (K62). Link domain is `LINK_DOMAIN` in packages/kernel/src/links.ts (`EXPO_PUBLIC_LINK_DOMAIN`, placeholder links.example.com).
- Placeholder rate limits (K40): group create, manage_group, suggestions, reaction; `feed.source_daily_cap` placeholder 3; `content.max_photos` = 4.
- No moderation log yet: `group.member_removed` is the interim record; K87 should call `log_action` from `groups.remove_member` and may backfill. Move admit kinds into a table.
- Gate: a member suspended by sanction can't finish the profile or suggestions step (admit refuses); a shared link is kept in memory only through the gate.
- K59: starter list not seeded (Kouri-Vini names, ADR 0007); Nouzòt page exclusion waits for K75/K99; no admin screen for set_suggestions.
- Held group names save with no review path (K89); removal from an open group allows instant rejoin (K89).
- List caps without cursors: actor_groups 100, join requests 100. graph.list_follows names hidden profiles.
- UI: no kit Toast (share "Link copied." is inline), radio group, busy announcement or hidden-author avatar variant; tab labels sit below the tab buttons; Share only on the post screen; web Share untested in Safari; no realtime (edits and likes need a refresh); pending join request can't be withdrawn.
- Dependabot PRs #11 and #13 fail and stay unmerged. Stray branch k52-tmp (the API refuses deletes). Preview-video workflow (commit 33dd1bd) not merged; its ffmpeg step exited 127.

## Decisions

- `moderation.admit` was redefined in 0020, 0033 and 0034; the next redefinition starts from 0034's body.
- PostgREST runs stable functions read-only: no row locks in reads (pgTAP checks with a read-only transaction).
- `api.get_post` returns `shareable` (0035): published and not in a private group.
- Tab buttons have testID `tab-<name>`; Maestro taps by id.
- Fake account post ids are UUIDs (`FAKE_POST_IDS`).

## Waiting on a person

- Link domain, app name and static host for K63; EAS env `EXPO_PUBLIC_LINK_DOMAIN`.
- Hosted Supabase dev/prod, Expo/EAS, Sentry, branch protection, ADRs 0009–0011, bundle IDs, K49 screening provider and key, K40 limit values, fonts dev build, dark palette, LICENSE, the work email on early commits.

## Next

- Arc 6 starts with K64 (messaging schema, message policy, direct messages): tech-specs.md §4.9 messaging (about line 536); decision K65 default (no to both in v1).
- Next migration is 0036; next pgTAP file is 073.
