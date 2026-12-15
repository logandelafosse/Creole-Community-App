# 0001: Strict layers

Status: accepted

Modules sit in layers L0 to L7; apps are L8. A module imports only lower layers, through its package entry (`index.ts`) or `native.ts`. Leaf modules (feed, sources, notifications) are imported only by apps. The map lives in `docs/architecture/layers.json` and a lint rule enforces it.

Why: deep modules with shallow screens stay deep only if nothing reaches around them.

Consequence: a lower module learns about a higher one through a registry row (ADR 0005) or an event (ADR 0004).
