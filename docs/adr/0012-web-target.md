# 0012: The web app is for members, on its own free static host

Status: Proposed — default until Logan answers (K103)

Q1, what it shows: the full app (ADR 0010) for signed-in members, who may read posts there. A signed-out visitor sees only the language and sign-in screens; any other address goes to sign-in and opens after the gate.

Q2, where: its own free host, apart from the link domain (K62). Share links keep landing on the link site's fallback page, with no link to the web app until Logan says yes. Hosts and the recommendation (Cloudflare Pages; Logan picks): `docs/spikes/k103-web-hosting.md`.

Why: nothing is public, so the export is one page (`web.output: "single"`) that any static host serves with one fallback rule (`tools/release/prepare-web.js`, which refuses a build without the Supabase settings, as it would have no gate).

Consequences: owner steps in `docs/agents/session-facts.md`, "Web app (K104)". Public pages later would be a new decision touching `content.visible_to` and K62's "no post content" rule.
