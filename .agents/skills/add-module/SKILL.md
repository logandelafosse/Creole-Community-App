---
name: add-module
description: Use when a new module package is needed. Adds the package, its layer entry, and its entries.
---

# Add a module

1. Add the module to `docs/architecture/layers.json` with its layer. Lint fails for a package that is not listed.
2. Create `packages/<name>/` with `package.json` (`@kv/<name>`, exports `.` and `./native`), `tsconfig.json` extending `../../tsconfig.base.json`, `src/index.ts` (platform-neutral), and `src/native.ts` (React Native components).
3. Run `node tools/gen-layers-doc.js` to refresh `docs/architecture/layers.md`. Add the package to the table in `docs/architecture.md`, then run `npm run map`.
4. Add the module's private Postgres schema in a new migration (see `add-migration`).
5. Add a line to `CONTEXT.md` if the module brings a new term.

## Before reporting done

Run `npm run lint`, `npm run typecheck`, and `npm test`. The layer fixtures in `tools/lint-fixtures/` still pass.
