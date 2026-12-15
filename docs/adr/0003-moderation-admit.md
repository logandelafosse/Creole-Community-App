# 0003: One admission gate

Status: accepted

Every write RPC calls `moderation.admit(action_kind, text)` first. It checks the onboarding gate, sanctions, rate limits, and the word filter, and returns `allow`, `hold`, or `reject` with a reason code.

Why: the community rules, new-account limits, and word filter are one call instead of many copies.

Consequence: the client never decides admission. Exemptions (the gate RPCs) are listed in `kernel.invariant_exemptions` with a reason.
