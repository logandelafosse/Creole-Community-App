# 0012: The web app is for members, on its own free static host

Status: Proposed — default until Logan answers (K103)

Q1, what it shows: the full app (ADR 0010) for signed-in members, who may read posts there through the same views (`content.posts_visible`). A signed-out visitor sees only the language and sign-in screens; any other path, a post's included, goes to sign-in and opens after the gate (`/closed`, a fixed notice with no member content, also opens by its address). No push on web; Share copies the link where the browser has no share sheet; Add to calendar downloads an `.ics` file.

Q2, where: its own host, apart from the link domain (K62), on a free plan (owner rule). Share links keep landing on the link site's fallback page, which shows no post content; it offers no link to the web app until Logan says yes. Host options, limits and the recommendation (Cloudflare Pages; Logan picks): `docs/spikes/k103-web-hosting.md`.

Why: nothing is public, so nothing needs rendering for search engines; the export is one page (`web.output: "single"`) that any static host serves with one fallback rule (`tools/release/prepare-web.js`).

Consequences: the web address goes in each Supabase project's Auth redirect URLs (owner steps in `docs/agents/session-facts.md`, "Web app (K104)"). A web build must carry the Supabase settings, or it has no gate; `prepare-web.js` refuses one without them. Desktop share-link behaviour: `docs/testing.md`, "Share links on a desktop". Public pages later would be a new decision touching `content.visible_to` and the K62 "no post content" rule.
