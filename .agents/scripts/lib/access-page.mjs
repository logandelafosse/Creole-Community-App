// Reads docs/security/access-rules.md, the page tools/db/access-rules.mjs writes from the database,
// and says which protection a change to it takes away. That change waits for the owner
// (owner-review.mjs). A page that only gains lines doesn't.
export const ACCESS_PAGE = 'docs/security/access-rules.md';

const cellsOf = (line) =>
  line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((cell) => cell.trim());

/** The page's lines by section: { heading: [[cell, ...], ...] }. */
function sections(page) {
  const found = {};
  let heading = '';
  for (const line of (page ?? '').split('\n')) {
    if (line.startsWith('## ')) found[(heading = line.slice(3))] = [];
    else if (/^\| `/.test(line)) found[heading]?.push(cellsOf(line));
    else if (/^- `/.test(line)) found[heading]?.push([line.slice(2)]);
  }
  return found;
}

/** How often each check and refusal stands in a function, whatever its arguments. */
function checksByFunction(rows = []) {
  const all = new Map();
  for (const [label, list] of rows) {
    const name = label.replace(/\(.*$/, '').replace(/`/g, '');
    const checks = all.get(name) ?? new Map();
    for (const [, text] of list.matchAll(/`([^`]+)`/g)) {
      const [, check, times] = /^(.*?)(?: x(\d+))?$/.exec(text);
      checks.set(check, (checks.get(check) ?? 0) + Number(times ?? 1));
    }
    all.set(name, checks);
  }
  return all;
}

const CHECKS = 'The checks inside each function';
const SHUT = "Tables that nobody but the database's own functions can reach";
// A function that nobody can call any more, or a table that is gone, takes no protection away.
const MAY_GO = /can call$|^Functions behind|^Tables that visitors/;

/** What the new page no longer protects, one line for each; empty when nothing went. */
export function lostRules(before, after) {
  const [old, now] = [sections(before), sections(after)];
  const lost = [];
  const checks = checksByFunction(now[CHECKS]);
  for (const [name, had] of checksByFunction(old[CHECKS])) {
    const has = checks.get(name);
    // Every function has a line, so without one it is gone.
    if (!has && after) continue;
    for (const [check, times] of had) {
      if ((has?.get(check) ?? 0) < times) lost.push(`${name} no longer has ${check}`);
    }
  }
  for (const [heading, rows] of Object.entries(old)) {
    if (heading === CHECKS) continue;
    // The table and the rule's name for a row rule, the first cell for all others.
    const key = (row) => (heading === 'Row rules' ? row.slice(0, 2).join(' ') : row[0]);
    const lines = new Map((now[heading] ?? []).map((row) => [key(row), row.join('|')]));
    for (const row of rows) {
      const line = lines.get(key(row));
      if (line === row.join('|')) continue;
      if (line === undefined && after && MAY_GO.test(heading)) continue;
      if (heading === SHUT && line === undefined && after) {
        const open = (now['Tables that visitors or members can reach'] ?? []).some(
          ([table]) => table === row[0],
        );
        const changed = (now[SHUT] ?? []).some(([table]) => table.startsWith(row[0]));
        if (!open && !changed) continue;
      }
      lost.push(`${heading}: ${key(row)} ${line === undefined ? 'is gone' : 'changed'}`);
    }
  }
  return lost;
}
