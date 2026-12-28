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
  for (const line of (page ?? '').split(/\r?\n/)) {
    if (line.startsWith('## ')) found[(heading = line.slice(3))] = [];
    else if (/^\| `/.test(line)) found[heading]?.push(cellsOf(line));
  }
  return found;
}

const nameOf = (label) => label.replace(/\(.*$/, '').replace(/`/g, '');

/** How often each check and refusal stands in a function, whatever its arguments (or `by` label). */
function checksByFunction(rows, by = nameOf) {
  const all = new Map();
  for (const [label, list = ''] of rows) {
    const name = by(label);
    const checks = all.get(name) ?? new Map();
    for (const [, text] of list.matchAll(/`([^`]+)`/g)) {
      const [, check, times] = /^(.*?)(?: x(\d+))?$/.exec(text);
      // Who is asking can be looked up once and kept, so how often says nothing.
      checks.set(check, check === 'auth.uid' ? 1 : (checks.get(check) ?? 0) + Number(times ?? 1));
    }
    all.set(name, checks);
  }
  return all;
}

const CHECKS = 'The checks inside each function';
const RULES = 'Row rules';
const PER_TABLE = [RULES, 'Triggers'];
const REACHED = 'Tables that visitors or members can reach';
const SHUT = 'Tables that neither visitors nor members can reach';
const INNER = "Functions behind the API that members' own rights can run";
const CALLS = ['What only the server can call', 'What members can call', 'What visitors can call'];
// What is gone from here can't be called or read any more, so nothing is lost with it.
const MAY_GO = [...CALLS, INNER, REACHED, SHUT];

/** What the new page no longer protects, one line for each; empty when nothing went. */
export function lostRules(before, after) {
  const [old, now] = [sections(before), sections(after)];
  const rows = (page, heading) => page[heading] ?? [];
  const lost = [];
  if (after) {
    for (const heading of Object.keys(old)) {
      if (!now[heading]) lost.push(`The page's part "${heading}" is gone`);
    }
  }

  // Checks and refusals inside each function.
  const [had, has] = [checksByFunction(rows(old, CHECKS)), checksByFunction(rows(now, CHECKS))];
  const fresh = [...has].filter(([name]) => !had.has(name));
  const missing = (checks, from) =>
    [...checks].filter(([check, times]) => (from?.get(check) ?? 0) < times).map(([check]) => check);
  // The same function first: a new one with its name could bring the checks that it lost.
  const itself = (page) => checksByFunction(rows(page, CHECKS), (label) => label);
  const [hadItself, hasItself] = [itself(old), itself(now)];
  for (const [label, checks] of hadItself) {
    if (!hasItself.has(label)) continue;
    for (const check of missing(checks, hasItself.get(label))) {
      lost.push(`${nameOf(label)} no longer has ${check}`);
    }
  }
  for (const [name, checks] of had) {
    if (has.has(name)) {
      for (const check of missing(checks, has.get(name))) {
        lost.push(`${name} no longer has ${check}`);
      }
    } else if (
      // Every function has a line, so this one is gone. A new one may be the same under another name.
      checks.size &&
      (!after || (fresh.length && !fresh.some(([, other]) => !missing(checks, other).length)))
    ) {
      lost.push(`${name} is gone, and no new function has all its checks`);
    }
  }

  // Who can call what: a function that more people can call, or a new one that asks nothing.
  const level = (page, by = (label) => label) => {
    const found = new Map();
    CALLS.forEach((heading, n) =>
      rows(page, heading).forEach(([label]) =>
        found.set(by(label), Math.max(found.get(by(label)) ?? 0, n)),
      ),
    );
    return found;
  };
  if (before) {
    const [was, wasByName, is] = [level(old), level(old, nameOf), level(now)];
    const asks = (checks) => [...(checks?.keys() ?? [])].some((check) => check !== 'kv:invalid');
    for (const [label, n] of is) {
      const name = nameOf(label);
      const people = CALLS[n].slice(5, -9);
      // The same function with other arguments: its old line is gone.
      const moved = [...was.keys()].some((one) => nameOf(one) === name && !is.has(one));
      const before = was.get(label) ?? (moved ? wasByName.get(name) : undefined);
      if (n > before) lost.push(`${name}: ${people} can call it now`);
      else if (before === undefined && n > 0 && !asks(hasItself.get(label))) {
        lost.push(`${name} is new, ${people} can call it, and it checks nothing`);
      }
    }
    // Not in the API, and still: a function that was there, and that members' rights can run now.
    const ran = new Set(rows(old, INNER).flatMap(([label]) => [label, nameOf(label)]));
    for (const [label] of rows(now, INNER)) {
      const there = hadItself.has(label);
      if (there ? !ran.has(label) : had.has(nameOf(label)) && !ran.has(nameOf(label))) {
        lost.push(`${nameOf(label)}: members' own rights can run it now`);
      }
    }
  }

  const tablesOf = (page) =>
    new Set([...rows(page, REACHED), ...rows(page, SHUT)].map(([table]) => table));
  const [tablesThen, tablesNow] = [tablesOf(old), tablesOf(now)];
  // Supabase's own tables: always there, and on no list above.
  const theirs = (table) => /^`(auth|storage|realtime)\./.test(table);

  // Everything else, line by line. The first two cells name a row rule or a trigger.
  const key = (heading, row) => (PER_TABLE.includes(heading) ? row.slice(0, 2).join(' ') : row[0]);
  for (const [heading, lines] of Object.entries(old)) {
    if (heading === CHECKS || (after && !now[heading])) continue;
    const next = new Map(rows(now, heading).map((row) => [key(heading, row), row.join('|')]));
    for (const row of lines) {
      const line = next.get(key(heading, row));
      if (line === row.join('|')) continue;
      if (line === undefined && after) {
        // Its table is gone too, or can be reached now.
        const tableStays = tablesNow.has(row[0]) || theirs(row[0]);
        const goes = PER_TABLE.includes(heading) || heading === SHUT;
        if (goes ? !tableStays : MAY_GO.includes(heading)) continue;
      }
      const what = line === undefined && heading !== SHUT ? 'is gone' : 'changed';
      lost.push(`${heading}: ${key(heading, row)} ${what}`);
    }
  }
  // A new row rule shows more rows, unless its table is new too.
  if (before) {
    const rules = new Set(rows(old, RULES).map((row) => key(RULES, row)));
    for (const row of rows(now, RULES)) {
      if (!rules.has(key(RULES, row)) && (theirs(row[0]) || tablesThen.has(row[0]))) {
        lost.push(`${RULES}: ${key(RULES, row)} is new`);
      }
    }
  }
  return [...new Set(lost)];
}
