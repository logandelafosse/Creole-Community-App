/**
 * Finds hand-drawn diagrams in docs/ whose code changed after somebody last compared the two.
 *
 * Every mermaid diagram there has a comment above it that names what it was drawn from, and a hash of it:
 *
 *   <!-- Drawn from: sql content.visible_to; ts packages/media/src/index.ts uploadPhoto. Compared: 0123abcd -->
 *
 * - `sql <schema>.<function>`: the function's newest version in the migrations
 * - `ts <file> <name>`: a function or a constant in that file
 * - `jobs <file>`: what starts a workflow, its jobs and their order, and the choices it offers
 *
 * Comments and layout don't count. What this can't notice is a change outside what the comment names,
 * or whether whoever wrote the new hash really looked.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const MIGRATIONS = 'supabase/migrations';
// Written by `npm run map`, which has its own test.
const MADE = ['docs/architecture/map.md', 'docs/architecture/layers.md'];

function markdown(root, dir = 'docs') {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return markdown(root, file);
    return entry.name.endsWith('.md') && !MADE.includes(file) ? [file] : [];
  });
}

/** Each database function's newest version, or null once it is dropped. */
function sqlFunctions(sql) {
  const found = new Map();
  const statement =
    /\bcreate\s+(?:or\s+replace\s+)?function\s+([\w.]+)\s*\([^;]*?\bas\s+(\$\w*\$)[^]*?\2|\bdrop\s+function\s+(?:if\s+exists\s+)?([\w.]+)/gi;
  for (const [text, name, , gone] of sql.matchAll(statement)) {
    if (gone) found.set(gone.toLowerCase(), null);
    else found.set(name.toLowerCase(), text.replace(/^create\s+or\s+replace/i, 'create'));
  }
  return found;
}

function tsPart(text, name) {
  const file = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true);
  const node = file.statements.find((s) =>
    ts.isVariableStatement(s)
      ? s.declarationList.declarations.some((d) => d.name.getText() === name)
      : s.name?.getText() === name,
  );
  const printer = ts.createPrinter({ removeComments: true });
  return node && printer.printNode(ts.EmitHint.Unspecified, node, file);
}

function workflow(text) {
  const jobs = text.split(/^jobs:\n/m)[1] ?? '';
  const names = [...jobs.matchAll(/^ {2}([\w-]+:)|^ {4}(needs:.*)$/gm)].map(([line]) => line);
  const starts = /^on:\n(?:[ #].*\n)*/m.exec(text)?.[0].replace(/#.*/g, '') ?? '';
  const choices = [...text.matchAll(/^ +options: *(.+)$/gm)].map(([, list]) => list);
  return names.length ? [starts, ...names, ...choices].join('\n') : undefined;
}

/** One line for each diagram that somebody has to look at. `changes` stands in for files. */
function staleDiagrams(root, changes = {}) {
  const read = (file) => {
    const full = path.join(root, file);
    const text = changes[file] ?? (fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '');
    return text.replaceAll('\r\n', '\n');
  };
  const added = Object.keys(changes);
  const under = (dir) => added.filter((file) => file.startsWith(`${dir}/`));
  const migrations = [
    ...new Set([
      ...fs.readdirSync(path.join(root, MIGRATIONS)).map((name) => `${MIGRATIONS}/${name}`),
      ...under(MIGRATIONS),
    ]),
  ].sort();
  const functions = sqlFunctions(
    migrations
      .map((file) =>
        read(file).replace(/'(?:[^']|'')*'|--.*|\/\*[^]*?\*\//g, (s) => (s[0] === "'" ? s : ' ')),
      )
      .join('\n;\n'),
  );
  const source = (item) => {
    const [kind, where, name] = item.split(/\s+/);
    if (kind === 'sql') return functions.get(where) ?? undefined;
    if (kind === 'ts') return tsPart(read(where), name);
    return kind === 'jobs' ? workflow(read(where)) : undefined;
  };

  const problems = [];
  const docs = new Set([...markdown(root), ...under('docs').filter((f) => f.endsWith('.md'))]);
  for (const file of docs) {
    const text = read(file);
    for (const { index } of text.matchAll(/^ *```mermaid$/gm)) {
      const before = text.slice(0, index);
      const line = before.split('\n').length;
      const heading = before
        .match(/^#+ .*$/gm)
        ?.at(-1)
        ?.replace(/^#+ /, '');
      const at = `${file}:${line} (${heading})`;
      const [, list, hash] =
        /<!-- Drawn from: ([^>]+)\. Compared: (\w+) -->\n+$/.exec(before) ?? [];
      if (!list) {
        problems.push(
          `${at}: say above the diagram what it was drawn from, as tools/architecture/diagrams.js describes.`,
        );
        continue;
      }
      const items = list.split(/;\s+/);
      const texts = items.map(source);
      const lost = items.filter((_, i) => texts[i] === undefined);
      if (lost.length) {
        problems.push(`${at}: drawn from ${lost.join(' and ')}, which isn't there any more.`);
        continue;
      }
      const now = crypto
        .createHash('sha256')
        .update(texts.map((t) => t.replace(/\s+/g, ' ')).join('\n'))
        .digest('hex')
        .slice(0, 8);
      if (now !== hash) {
        problems.push(
          `${at}: ${list} changed since the diagram was compared with it. Compare them, redraw what no longer fits, and then write "Compared: ${now}".`,
        );
      }
    }
  }
  return problems;
}

module.exports = { staleDiagrams };
