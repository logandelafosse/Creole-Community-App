/**
 * Writes docs/architecture/layers.md from layers.json.
 * Usage: node tools/gen-layers-doc.js [--check]
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const outPath = path.join(root, 'docs', 'architecture', 'layers.md');

function render() {
  const layers = JSON.parse(
    fs.readFileSync(path.join(root, 'docs/architecture/layers.json'), 'utf8'),
  );
  const byLayer = new Map();
  for (const [name, def] of Object.entries(layers.packages)) {
    if (!byLayer.has(def.layer)) byLayer.set(def.layer, []);
    byLayer.get(def.layer).push({ name, def });
  }
  const lines = [
    '# Layer map',
    '',
    'Generated from `layers.json` by `node tools/gen-layers-doc.js`. Do not edit by hand.',
    '',
    'A package imports only packages in a lower layer, through `@kv/<name>` or `@kv/<name>/native`.',
    'Leaf packages are imported only by apps.',
    '',
    '| Layer | Packages | Notes |',
    '| --- | --- | --- |',
  ];
  for (const layer of [...byLayer.keys()].sort((a, b) => a - b)) {
    const entries = byLayer.get(layer);
    const notes = entries
      .map(({ name, def }) => {
        const bits = [];
        if (def.leaf) bits.push('leaf');
        if (def.kind) bits.push(def.kind);
        if (def.allow) bits.push(`may import ${def.allow.join(', ')}`);
        if (def.importableBy) bits.push(`imported only by ${def.importableBy.join(', ')}`);
        return bits.length ? `${name}: ${bits.join('; ')}` : null;
      })
      .filter(Boolean)
      .join('. ');
    lines.push(`| L${layer} | ${entries.map((e) => e.name).join(', ')} | ${notes} |`);
  }
  lines.push(`| L${layers.apps.layer} | apps/* | may import any package |`, '');
  return lines.join('\n');
}

if (require.main === module) {
  const text = render();
  if (process.argv.includes('--check')) {
    const current = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';
    if (current !== text) {
      console.error(
        'docs/architecture/layers.md is out of date. Run: node tools/gen-layers-doc.js',
      );
      process.exit(1);
    }
  } else {
    fs.writeFileSync(outPath, text);
  }
}

module.exports = { render };
