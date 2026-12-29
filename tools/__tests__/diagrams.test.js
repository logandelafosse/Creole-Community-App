// The hand-drawn diagrams in the docs were compared with the code they show, as it is now.
const fs = require('node:fs');
const path = require('node:path');

const { staleDiagrams } = require('../architecture/diagrams');

const root = path.resolve(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const GUIDE = 'docs/architecture.md';
const NEXT = 'supabase/migrations/9999_next.sql';
const HOSTED = '.github/workflows/hosted.yml';
const MEDIA = 'packages/media/src/index.ts';

const now = staleDiagrams(root);
/** What a change adds, so a diagram that is out of date already fails only the first test. */
const added = (changes) => staleDiagrams(root, changes).filter((line) => !now.includes(line));
/** The same without the patterns page, which draws much of the same code a second time. */
const after = (changes) => added(changes).filter((line) => !line.startsWith('docs/patterns.md:'));
const swap = (file, from, to) => {
  const text = read(file);
  expect(text).toContain(from);
  return { [file]: text.replace(from, to) };
};

test('no diagram is older than the code it shows. If this fails: compare the two, then follow the message', () => {
  expect(now).toEqual([]);
});

test('a new version of a database function asks for a look at its diagram only', () => {
  const sql = (body) =>
    `create or replace function content.visible_to(viewer uuid, post content.posts) returns boolean as $$ ${body} $$;`;
  expect(after({ [NEXT]: sql('select true') })).toEqual([
    expect.stringMatching(
      /^docs\/architecture\.md:\d+ \(How a read works\): .*Compared: [0-9a-f]{8}"\.$/,
    ),
  ]);
  expect(after({ [NEXT]: `-- ${sql('select true')}` })).toEqual([]);
  expect(after({ [NEXT]: `/* ${sql('select true')} */` })).toEqual([]);
});

test('a change names every page that shows the code', () => {
  expect(added({ [NEXT]: 'drop function messaging.may_join(text);' })).toEqual([
    expect.stringMatching(/^docs\/architecture\.md:/),
    expect.stringMatching(/^docs\/patterns\.md:/),
  ]);
});

test('a dropped or renamed source is named', () => {
  expect(after({ [NEXT]: 'drop function messaging.may_join(text);' })).toEqual([
    expect.stringContaining("drawn from sql messaging.may_join, which isn't there any more"),
  ]);
  expect(after(swap(MEDIA, 'function uploadPhoto(', 'function sendPhoto('))).toEqual([
    expect.stringContaining('uploadPhoto'),
  ]);
});

test('client code counts, and a comment or a neighbor in the same file does not', () => {
  const start = '  const account = await signedInAccount(client);';
  expect(after(swap(MEDIA, start, `  // Who is it?\n${start}`))).toEqual([]);
  expect(after(swap(MEDIA, start, `  await wait();\n${start}`))).toHaveLength(1);
  expect(
    after(swap(MEDIA, 'POST_PHOTO_LINK_SECONDS = 15', 'POST_PHOTO_LINK_SECONDS = 20')),
  ).toEqual([]);
});

test("a workflow's start, jobs, order and choices count, and the version of an action does not", () => {
  expect(
    after(swap(HOSTED, 'options: [check, migrate,', 'options: [check, seed, migrate,')),
  ).toEqual([expect.stringContaining('(From a pull request to dev)')]);
  expect(after(swap(HOSTED, '  guard:', '  keeper:'))).toHaveLength(1);
  expect(after(swap(HOSTED, '    needs: guard\n', ''))).toHaveLength(1);
  expect(after(swap(HOSTED, 'on:\n', 'on:\n  push:\n'))).toHaveLength(1);
  expect(after(swap(HOSTED, 'actions/checkout@3d3c', 'actions/checkout@4d3c'))).toEqual([]);
});

test('a new diagram has to say what it was drawn from', () => {
  const text = `${read(GUIDE)}\n## New\n\n\`\`\`mermaid\nflowchart TD\n  a --> b\n\`\`\`\n`;
  expect(after({ [GUIDE]: text })).toEqual([
    expect.stringMatching(/\(New\): say above the diagram what it was drawn from/),
  ]);
});
