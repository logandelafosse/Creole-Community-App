---
name: i18n-strings
description: Use when a screen or component needs text. Adds keys to the English catalog only.
---

# Add UI strings

1. Add each key to `packages/catalogs/en.json` only. Name keys by screen or module: `feed.empty.title`.
2. Never add values to `fr.json` or `lou.json`. Never translate, guess, or complete Kouri-Vini or French text. A qualified speaker adds checked strings later.
3. Render with `t(key, params)` or `<Term k="..."/>`. No literal text in JSX.
4. Modules return codes and parameters; the screen turns a code into text with `t()`.

## Before reporting done

Run `npm run lint` (literal-text rule) and the `i18n` check (key parity, interpolation variables, unused keys).
