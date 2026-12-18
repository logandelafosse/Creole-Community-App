const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const script = path.join(root, 'scripts/check-i18n.mjs');

// The script is ESM; run it in a child Node process and return the JSON result.
function call(fn, ...args) {
  const code = `import * as m from ${JSON.stringify(script)};
    process.stdout.write(JSON.stringify(m[${JSON.stringify(fn)}](...${JSON.stringify(args)})));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout);
}

// Fixture catalogs use made-up placeholder text, never real French or Kouri-Vini.
const en = { feed: { empty: 'Nothing yet', count: '{{count}} posts by {{name}}' } };

describe('catalogProblems', () => {
  it('passes empty fr, lou, and checked', () => {
    expect(call('catalogProblems', { en, fr: {}, lou: {}, checked: {} })).toEqual([]);
  });

  it('allows fr and lou to hold a subset of the English keys', () => {
    const fr = { feed: { empty: 'xx-fr' } };
    expect(call('catalogProblems', { en, fr, lou: {}, checked: { fr: ['feed.empty'] } })).toEqual(
      [],
    );
  });

  it('checks es.json like fr.json and lou.json', () => {
    expect(call('catalogProblems', { en, es: {}, checked: {} })).toEqual([]);
    const es = { feed: { extra: 'xx-es' } };
    expect(call('catalogProblems', { en, es })).toEqual(['es: feed.extra is not in en.json']);
    expect(call('catalogProblems', { en, checked: { es: ['feed.empty'] } })).toEqual([
      'checked: es lists feed.empty, which has no es text',
    ]);
  });

  it('rejects a key that English does not have', () => {
    const lou = { feed: { extra: 'xx-lou' } };
    expect(call('catalogProblems', { en, lou })).toEqual(['lou: feed.extra is not in en.json']);
  });

  it('rejects variables that differ from English', () => {
    const fr = { feed: { count: 'xx {{total}} xx {{name}}' } };
    expect(call('catalogProblems', { en, fr })).toEqual([
      'fr: feed.count has variables [name, total] but English has [count, name]',
    ]);
  });

  it('accepts the same variables in another order', () => {
    const fr = { feed: { count: 'xx {{name}} xx {{ count }}' } };
    expect(call('catalogProblems', { en, fr })).toEqual([]);
  });

  it('rejects an empty English string', () => {
    expect(call('catalogProblems', { en: { a: { b: '' } } })).toEqual([
      'en: a.b must be a non-empty string',
    ]);
  });

  it('rejects checked keys with no text or no English key', () => {
    expect(call('catalogProblems', { en, checked: { lou: ['feed.empty', 'feed.gone'] } })).toEqual([
      'checked: lou lists feed.empty, which has no lou text',
      'checked: lou lists feed.gone, which is not in en.json',
    ]);
  });
});

describe('unusedKeys', () => {
  it('finds keys that no source names', () => {
    expect(call('unusedKeys', en, ["t('feed.empty')"])).toEqual(['feed.count']);
  });

  it('counts a key built from a prefix as used', () => {
    expect(call('unusedKeys', en, ['const key = `feed.${name}`;'])).toEqual([]);
  });
});

describe('the repo catalogs', () => {
  it('pass the check', () => {
    expect(call('check', root)).toEqual([]);
  });
});
