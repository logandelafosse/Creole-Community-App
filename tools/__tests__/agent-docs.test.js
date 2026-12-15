const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

/** The text between the invariants markers. */
function invariants(file) {
  const match = read(file).match(/<!-- invariants:start -->([\s\S]*?)<!-- invariants:end -->/);
  if (!match) throw new Error(`${file} has no invariants block`);
  return match[1].trim();
}

test('AGENTS.md, REVIEW.md, and the pstack setup state the same invariants in the same words', () => {
  expect(invariants('REVIEW.md')).toBe(invariants('AGENTS.md'));
  expect(invariants('docs/agents/pstack.md')).toBe(invariants('AGENTS.md'));
  expect(invariants('AGENTS.md').match(/^\d\. /gm)).toHaveLength(5);
});

test('CLAUDE.md points to AGENTS.md', () => {
  expect(read('CLAUDE.md')).toMatch(/AGENTS\.md/);
});

test('the Kouri-Vini rule says to leave the key in English', () => {
  expect(invariants('AGENTS.md')).toMatch(
    /Never write, complete, or invent Kouri-Vini or French text/,
  );
  expect(invariants('AGENTS.md')).toMatch(/Add the key in English only/);
});

test('the ADRs are numbered in order, each under 15 lines', () => {
  const adrs = fs.readdirSync(path.join(root, 'docs/adr')).filter((f) => /^\d{4}-.*\.md$/.test(f));
  expect(adrs.length).toBeGreaterThanOrEqual(8);
  expect(adrs.map((f) => Number(f.slice(0, 4)))).toEqual(adrs.map((_, i) => i + 1));
  for (const adr of adrs) {
    expect(read(`docs/adr/${adr}`).trimEnd().split('\n').length).toBeLessThan(15);
  }
});
