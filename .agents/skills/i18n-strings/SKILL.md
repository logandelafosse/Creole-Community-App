---
name: i18n-strings
description: Use when a screen or component needs text. Adds keys to the English catalog only.
---

# Add UI strings

1. Add each key to `packages/catalogs/en.json` only. Name keys by screen or module: `feed.empty.title`.
2. Never add values to `fr.json`, `lou.json`, `es.json` or `checked.json`. Never translate, guess, or complete Kouri-Vini or French text. A qualified speaker adds checked strings later (ADR 0007). Spanish text waits on the owner's decision; don't write it either.
3. Render shown text so it can carry the marker:
   - inside a kit `<Text>`: `<Term k="feed.empty.title" />`;
   - kit props that show text (`title`, `label`, `body`, `error`): `title={term('feed.empty.title')}`;
   - `t(key, params)` only where no marker can show: accessibility hints, alerts, a `title` string for navigation.
   No literal text in JSX.
4. Modules return codes and parameters; the screen turns a code into text with `errorText(code)` or `term()`.
5. A component whose text comes from `t()` calls `useUiLanguage()` so it re-renders when the language changes. `<Term>` and the kit do this already.

## The marker

With French, Kouri-Vini or Spanish selected, a key that `checked.json` does not list shows its English text and a small marker; screen readers hear that no checked term exists yet. Screens never decide this. Text from data (names, posts) is passed as a plain string and never marked.

## Before reporting done

Run `npm run lint` (literal-text rule) and `npm run i18n:check` (key parity, interpolation variables, unused keys).
