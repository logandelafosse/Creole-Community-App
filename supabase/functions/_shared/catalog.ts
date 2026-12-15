// String catalog lookup for text a function sends (push and email copy).
// English is the source. K24 adds packages/catalogs/src/en.json; functions will
// import that file through this module, so no function holds copy of its own.
// Until then the catalog is empty and a lookup returns its key.

export type Catalog = Readonly<Record<string, string>>;

export const EMPTY_CATALOG: Catalog = Object.freeze({});

/** Looks up `key` and fills `{name}` placeholders. A missing key returns the key. */
export function translate(
  catalog: Catalog,
  key: string,
  vars: Readonly<Record<string, string | number>> = {},
): string {
  const text = catalog[key] ?? key;
  return text.replace(/\{([a-zA-Z0-9_]+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole,
  );
}
