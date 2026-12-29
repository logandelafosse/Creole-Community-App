// The README and the developer docs stay true to the repo: their links and
// paths exist, and their tables list every package and every Edge Function.
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const DOCS = [
  'README.md',
  'docs/getting-started.md',
  'docs/architecture.md',
  'docs/patterns.md',
  'docs/integrations.md',
  'docs/data-and-security.md',
  'docs/deployment.md',
  'docs/contributing.md',
  'docs/operations.md',
];
// Made by a command, so not in a fresh checkout.
const GENERATED = ['apps/mobile/.env.keys', 'apps/mobile/.env.local', 'apps/mobile/dist/web'];

/** The text without fenced code, so samples and diagrams are not read as prose. */
const prose = (file) => read(file).replace(/^ *```[\s\S]*?^ *```/gm, '');

/** The anchors GitHub gives a markdown file's headings. */
function anchors(file) {
  const seen = new Map();
  return prose(file)
    .split('\n')
    .filter((line) => /^#{1,6} /.test(line))
    .map((line) => {
      const slug = line
        .replace(/^#+ /, '')
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, '')
        .replace(/ /g, '-');
      const n = seen.get(slug) ?? 0;
      seen.set(slug, n + 1);
      return n ? `${slug}-${n}` : slug;
    });
}

/** The first two cells of each table row under a heading, without backticks. */
function tableUnder(file, heading) {
  const section = prose(file)
    .split(`\n${heading}\n`)[1]
    .split(/\n#{1,6} /)[0];
  return section
    .split('\n')
    .filter((line) => line.startsWith('| ') && !line.startsWith('| ---'))
    .slice(1)
    .map((line) =>
      line
        .split('|')
        .slice(1, 3)
        .map((cell) => cell.trim().replaceAll('`', '')),
    );
}

describe.each(DOCS)('%s', (file) => {
  test('links only to files and sections that exist', () => {
    const links = [...prose(file).matchAll(/\]\(([^)\s]+)\)/g)]
      .map((m) => m[1])
      .filter((link) => !/^https?:/.test(link));
    expect(links.length).toBeGreaterThan(5);
    const broken = links.filter((link) => {
      const [target, anchor] = link.split('#');
      const to = target ? path.join(path.dirname(file), target) : file;
      if (!fs.existsSync(path.join(root, to))) return true;
      return anchor !== undefined && !anchors(to).includes(anchor);
    });
    expect(broken).toEqual([]);
  });

  test('names only repo paths that exist', () => {
    const paths = [...prose(file).matchAll(/`([^`\s]+)`/g)]
      .map((m) => m[1])
      .filter((p) =>
        /^(apps|packages|supabase|tools|scripts|docs|link-site|\.github|\.maestro)\//.test(p),
      )
      .filter((p) => !/[<*]/.test(p) && !GENERATED.includes(p));
    expect(paths.filter((p) => !fs.existsSync(path.join(root, p)))).toEqual([]);
  });
});

test('the architecture doc lists every package with its layer', () => {
  const { packages } = JSON.parse(read('docs/architecture/layers.json'));
  const expected = Object.entries(packages).map(([name, p]) => [String(p.layer), name]);
  const listed = tableUnder('docs/architecture.md', '## Packages and layers');
  expect(listed.map((r) => r.join(' ')).sort()).toEqual(expected.map((r) => r.join(' ')).sort());
});

test('the architecture doc lists every Edge Function', () => {
  const functions = fs
    .readdirSync(path.join(root, 'supabase/functions'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_') && d.name !== 'node_modules')
    .map((d) => d.name);
  const listed = tableUnder('docs/architecture.md', '### Edge Functions').map(([name]) => name);
  expect(listed.sort()).toEqual(functions.sort());
});
