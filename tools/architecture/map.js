/**
 * Writes docs/architecture/map.md: the whole app on one page, drawn from what defines it.
 * Usage: npm run map [-- --check]
 *
 * Read from the code: the packages and what they import, the Edge Functions, who may call each and
 * what each calls, the timed jobs, the database schemas, the photo buckets, and the parts that hold
 * a sign of an outside service. Written by hand: what each is for (the tables in
 * docs/architecture.md and docs/integrations.md), what a job is for and which signs a service has
 * (docs/architecture/map.json). A part of the app with no words, or words for a part that is gone, is
 * a problem, and so is a form of one of these that this can't read. What it can't notice is a new npm
 * package that calls a service, or an address put together from a setting or a variable.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const PAGE = 'docs/architecture/map.md';
const WORDS = 'docs/architecture/map.json';
const CALLERS = {
  cron: 'a timed job',
  service: 'the server',
  member: 'a signed-in person',
  visitor: 'anyone',
};
// Addresses that code holds without calling them: examples, this computer, and names of formats.
const NOT_REAL = /(^|\.)(example(\.(com|org))?|localhost|invalid|test|w3\.org)$/;
const FUNCTIONS = 'supabase/functions';

const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const unique = (list) => [...new Set(list)].sort(order);

/** What one file imports, its text values, and the functions it asks for by name. */
function facts(file, text) {
  const found = { imports: [], strings: [], calls: [], constants: {}, callers: null };
  const literal = (node) => (node && ts.isStringLiteralLike(node) ? node.text : undefined);
  const visit = (node) => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    )
      found.strings.push(node.text);
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) found.imports.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression.name?.text ?? node.expression.text;
      const [first] = node.arguments;
      if (callee === 'require' || node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (literal(first)) found.imports.push(literal(first));
      } else if (callee === 'invoke' && first) {
        found.calls.push({ name: literal(first), constant: first.getText() });
      }
    } else if (ts.isVariableDeclaration(node) && literal(node.initializer)) {
      found.constants[node.name.getText()] = literal(node.initializer);
    } else if (ts.isPropertyAssignment(node) && node.name.getText() === 'callers') {
      found.callers = ts.isArrayLiteralExpression(node.initializer)
        ? node.initializer.elements.map(literal)
        : [];
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return found;
}

const known = new Map();
function factsOf(file, text) {
  const key = `${file}\n${text}`;
  if (!known.has(key)) known.set(key, facts(file, text));
  return known.get(key);
}

/** The repository's files, with `changes` in place of what is there. */
function sources(root, changes) {
  const kept = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
    .split('\0')
    .filter((file) => file && fs.existsSync(path.join(root, file)));
  const files = unique([...kept, ...Object.keys(changes)]);
  const read = (file) =>
    (changes[file] ?? fs.readFileSync(path.join(root, file), 'utf8')).replaceAll('\r\n', '\n');
  const isCode = (file) =>
    /\.(ts|tsx|js|jsx)$/.test(file) &&
    !/(^|\/)(__tests__|__mocks__|testing)\/|[._]test\.|\.config\.js$/.test(file);
  /** A folder's own code without its tests, and the files elsewhere that it imports by path. */
  const code = (folder) => {
    const reached = new Set();
    const add = (file) => {
      if (reached.has(file) || !files.includes(file)) return;
      reached.add(file);
      for (const to of factsOf(file, read(file)).imports.filter((i) => i.startsWith('.'))) {
        const target = path.posix.join(path.posix.dirname(file), to);
        if (!target.startsWith(`${folder}/`)) add(target);
      }
    };
    files.filter((file) => file.startsWith(`${folder}/`) && isCode(file)).forEach(add);
    return [...reached].map((file) => ({ file, ...factsOf(file, read(file)) }));
  };
  const folders = (parent) =>
    unique(
      files
        .filter((file) => file.startsWith(`${parent}/`))
        .map((file) => file.slice(parent.length + 1).split('/'))
        .filter((parts) => parts.length > 1)
        .map(([name]) => name),
    );
  // Without comments and the quotes around names. A quote inside a comment opens nothing.
  const sql = files
    .filter((file) => /^supabase\/migrations\/\d+_.*\.sql$/.test(file))
    .map((file) =>
      read(file).replace(/'(?:[^']|'')*'|--.*|\/\*[^]*?\*\/|"(\w+)"/g, (all, name) =>
        all[0] === "'" ? all : (name ?? ' '),
      ),
    )
    .join('\n;\n');
  return { read, code, folders, sql };
}

/** The rows of the first table under a heading, as { name: what it says in the column `about` }. */
function described(text, heading, name, about) {
  const section = text.split(`\n${heading}\n`)[1]?.split(/\n## /)[0] ?? '';
  const cells = (line) =>
    line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
  const lines = section.split('\n');
  const at = lines.findIndex((line) => line.startsWith('|') && cells(line).includes(name));
  if (at === -1) return {};
  const head = cells(lines[at]);
  const rows = [];
  for (const line of lines.slice(at + 2)) {
    if (!line.startsWith('|')) break;
    rows.push(cells(line));
  }
  return Object.fromEntries(
    rows.map((row) => [row[head.indexOf(name)].replaceAll('`', ''), row[head.indexOf(about)]]),
  );
}

/** How many parameters a list has. The commas inside a type or a default don't count. */
function parameters(list) {
  let depth = 0;
  let commas = 0;
  let i = 0;
  do {
    if (list[i] === '(') depth++;
    else if (list[i] === ')') depth--;
    else if (list[i] === ',' && depth === 1) commas++;
  } while (++i < list.length && depth);
  return /^\(\s*\)/.test(list) ? 0 : commas + 1;
}

/** The database functions that post to an Edge Function, by the newest body of each. */
function posts(sql, functions, problems) {
  const bodies = new Map();
  const statement =
    /\bcreate\s+(?:or\s+replace\s+)?function\s+([\w.]+)\s*(\([^;]*?)\bas\s+(\$\w*\$)([^]*?)\3|\bdrop\s+function\s+(?:if\s+exists\s+)?([^;]*)/gi;
  const rest = sql.replace(statement, (all, name, head, tag, body, dropped) => {
    if (name) bodies.set(name.toLowerCase(), { body, count: parameters(head) });
    for (const [, gone, list] of (dropped ?? '').matchAll(/([\w.]+)\s*(\([^)]*\))?(?:,|\s|$)/g)) {
      // One with other parameters is an older version, and the newest stays.
      const key = gone.toLowerCase();
      if (!list || bodies.get(key)?.count === parameters(list)) bodies.delete(key);
    }
    return ' ';
  });
  const post = /(?<!\bfunction\s+net\.)\bhttp_(?:post|get|delete)\s*\(/i;
  const unread = (where) =>
    problems.push(
      `${where} calls an address, and this can't read which Edge Function it is. Call it from a database function, with the name in one text, as in base_url || '/send-push'.`,
    );
  if (post.test(rest)) unread('A migration');
  const found = new Map();
  for (const [name, { body }] of bodies) {
    const to = functions.filter((fn) => new RegExp(`/${fn}['?]`).test(body));
    if (to.length) found.set(name, to);
    else if (post.test(body)) unread(`The database function ${name}`);
  }
  return found;
}

/** The timed jobs that are left after every migration has run, and what each one runs. */
function jobs(sql, posting, problems) {
  const found = new Map();
  const mentions =
    sql.match(
      /\bcron\s*\.\s*(?:schedule|unschedule|alter_job|schedule_in_database)\s*\(|\b(?:into|update|delete\s+from)\s+cron\s*\.\s*job\b/gi,
    ) ?? [];
  let understood = 0;
  const statement =
    /\bcron\.(?:unschedule\s*\(\s*'([\w-]+)'\s*\)|schedule\s*\(\s*'([\w-]+)'\s*,\s*'([^']+)'\s*,\s*(?:'((?:[^']|'')*)'|\$(\w*)\$([^]*?)\$\5\$)\s*\))/gi;
  for (const [, gone, name, when, quoted, , dollar] of sql.matchAll(statement)) {
    understood++;
    if (gone) found.delete(gone);
    else found.set(name, { name, when, runs: quoted ?? dollar });
  }
  if (understood !== mentions.length) {
    problems.push(
      `${mentions.length - understood} of the migrations' uses of cron can't be read. Write them as cron.schedule('name', 'schedule', 'sql') or cron.unschedule('name').`,
    );
  }
  for (const job of found.values()) {
    job.sql = /\b([a-z_]\w*\.\w+)\s*\(/i.exec(job.runs)?.[1];
    job.calls = posting.get(job.sql) ?? [];
    if (!job.sql || job.sql.startsWith('net.')) {
      problems.push(`The job ${job.name} has to run one database function, as 'select x.y()'.`);
    }
  }
  return [...found.values()].sort((a, b) => order(a.name, b.name));
}

function schemas(sql, problems) {
  const found = new Set();
  const statement =
    /(?<=^|;|\b(?:begin|then|else)\b)\s*(create|drop|alter)\s+schema\s+(?:if\s+(?:not\s+)?exists\s+)?(\w+)([^;]*)/gi;
  for (const [, verb, name, rest] of sql.matchAll(statement)) {
    if (/create/i.test(verb) && !/^authorization$/i.test(name)) found.add(name);
    else if (/drop/i.test(verb) && !rest.includes(',')) found.delete(name);
    else if (!/^\s*owner\b/i.test(rest)) {
      problems.push(
        `A migration changes the schema ${name} in a way this can't read. Write create schema x, or drop schema x, one to a statement.`,
      );
    }
  }
  return unique(found);
}

/** The photo buckets, and whether anyone who has a photo's address can open it. */
function buckets(sql, problems) {
  const found = new Map();
  const named = new Set();
  const unread = (what) =>
    problems.push(
      `A migration ${what} a photo bucket in a way this can't read. Write insert into storage.buckets (id, name, public) values ('x', 'x', false) on conflict (id) do nothing, or update storage.buckets set public = true where id = 'x'.`,
    );
  for (const [statement] of sql.matchAll(
    /\b(?:insert\s+into|update(?:\s+only)?|delete\s+from)\s+storage\.buckets\b[^;]*/gi,
  )) {
    if (/^insert/i.test(statement)) {
      const [rows, conflict = ''] = statement.split(/\bon\s+conflict\b/i);
      const values = [...rows.matchAll(/\('([^']+)',\s*'[^']+'(?:,\s*(true|false)\b)?/gi)];
      // A row that is written another way would be left out, so the rows are counted too.
      const rowCount = [...rows.matchAll(/(?:\bvalues|\),)\s*\(/gi)].length || 1;
      if (!/buckets\s*\(id, name(, public|\))/i.test(rows) || values.length !== rowCount)
        unread('adds');
      else if (/\bpublic\b/i.test(conflict)) unread('changes');
      for (const [, name, open] of values) {
        named.add(name);
        // Without `public` it is for the bare database that tests use. A second insert changes nothing.
        if (open && !found.has(name)) found.set(name, /true/i.test(open));
      }
    } else if (/^delete/i.test(statement)) {
      unread('deletes');
    } else if (/\bpublic\s*=/i.test(statement)) {
      const [, open, name] =
        /\bset\s+public\s*=\s*(true|false)\s+where\s+id\s*=\s*'([\w-]+)'\s*$/i.exec(statement) ??
        [];
      if (name) found.set(name, /true/i.test(open));
      else unread('changes');
    }
  }
  if ([...named].some((name) => !found.has(name))) unread('adds');
  return [...found].map(([name, open]) => ({ name, open })).sort((a, b) => order(a.name, b.name));
}

/**
 * The outside services of docs/integrations.md, and the parts of the app that use each: those that
 * hold one of its signs (an address, an npm package or a shared file), or those that map.json names
 * where code has no sign.
 */
function outside(parts, table, signs, problems) {
  const rows = Object.entries(table).map(([link, what]) => {
    const [, name, anchor] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(link) ?? [null, link, ''];
    return { name, anchor, what };
  });
  const has = (part, sign) =>
    part.code.some(
      ({ file, imports, strings }) =>
        file.endsWith(`/${sign}`) ||
        imports.some((to) => to === sign || to.startsWith(`${sign}/`)) ||
        strings.some((text) => text === sign || text.includes(`//${sign}`)),
    );
  const services = [];
  for (const row of rows) {
    const entry = signs.services[row.name];
    if (!entry) {
      problems.push(
        `docs/integrations.md has the service "${row.name}". Say in ${WORDS} what shows that code uses it ("signs"), who uses it when nothing does ("usedBy"), or why it isn't drawn ("leftOut").`,
      );
    } else if (!entry.leftOut) {
      for (const sign of (entry.signs ?? []).filter((s) => !parts.some((part) => has(part, s)))) {
        problems.push(`${WORDS}: no code has the sign "${sign}" of "${row.name}".`);
      }
      const named = entry.usedBy ?? [];
      for (const user of named.filter((name) => !parts.some((part) => part.name === name))) {
        problems.push(`${WORDS}: "${row.name}" is used by "${user}", which isn't there.`);
      }
      const users = parts.filter(
        (part) => named.includes(part.name) || entry.signs?.some((sign) => has(part, sign)),
      );
      services.push({ ...row, usedBy: users.map((part) => part.name) });
    }
  }
  for (const name of Object.keys(signs.services).filter((n) => !rows.some((r) => r.name === n))) {
    problems.push(`${WORDS} has the service "${name}", which isn't in docs/integrations.md.`);
  }

  const all = Object.values(signs.services).flatMap((entry) => entry.signs ?? []);
  const seen = new Set();
  for (const part of parts) {
    for (const text of part.code.flatMap((c) => c.strings)) {
      for (const [, host] of text.matchAll(/\b(?:https?|wss?):\/\/([\w-]+(?:\.[\w-]+)+)/g)) {
        seen.add(host);
        if (NOT_REAL.test(host) || all.includes(host) || signs.links[host]) continue;
        problems.push(
          `${part.name} has the address ${host}. If the app sends something there, add the service to docs/integrations.md and the address to its "signs" in ${WORDS}. If nothing is sent there, such as a link that people open, add it to "links" there.`,
        );
      }
    }
  }
  for (const host of Object.keys(signs.links).filter((h) => !seen.has(h))) {
    problems.push(`${WORDS}: no code has the link ${host}.`);
  }
  return services;
}

/**
 * Everything the page shows, and `problems`: what has no words, or words with nothing behind them.
 * `changes` holds the text of files as if they were different, for the tests.
 */
function readApp(root, changes = {}) {
  const { read, code, folders, sql } = sources(root, changes);
  const problems = [];
  const words = JSON.parse(read(WORDS));
  const guide = read('docs/architecture.md');
  const layers = JSON.parse(read('docs/architecture/layers.json')).packages;
  const about = described(guide, '## Packages and layers', 'Package', 'What it owns');
  const tasks = described(guide, '### Edge Functions', 'Function', 'What it does');
  const table = described(
    read('docs/integrations.md'),
    '## Integration status',
    'Integration',
    'Used for',
  );

  const names = folders('packages');
  const functions = folders(FUNCTIONS).filter((name) => !name.startsWith('_'));
  /** The Edge Functions that a part calls. */
  const asks = (part) => {
    const constants = Object.assign({}, ...part.code.map((c) => c.constants));
    const called = part.code
      // The client that every other call goes through.
      .filter(({ file }) => file !== 'packages/kernel/src/supabase.ts')
      .flatMap((c) => c.calls)
      .map(({ name, constant }) => name ?? constants[constant] ?? constant);
    const byAddress = part.code
      .flatMap((c) => c.strings)
      .flatMap((text) => /\/functions\/v1\/([\w-]+)/.exec(text)?.[1] ?? []);
    const all = [...called, ...byAddress];
    for (const to of all.filter((name) => !functions.includes(name))) {
      problems.push(
        `${part.name} calls "${to}", and no Edge Function has that name. Give invoke() the name, or a constant that holds only the name.`,
      );
    }
    return unique(all.filter((name) => functions.includes(name)));
  };

  const packages = names.map((name) => {
    const part = { name: `packages/${name}`, code: code(`packages/${name}/src`) };
    const imports = part.code.flatMap((c) => c.imports);
    return {
      name,
      part,
      layer: layers[name]?.layer,
      about: about[name],
      imports: unique(imports.flatMap((to) => /^@kv\/([\w-]+)/.exec(to)?.[1] ?? [])).filter(
        (to) => to !== name,
      ),
      calls: asks(part),
    };
  });
  const screens = { name: 'apps/mobile', code: code('apps/mobile') };
  const edge = functions.map((name) => {
    const part = { name, code: code(`${FUNCTIONS}/${name}`) };
    const callers =
      part.code.find(({ file }) => file === `${FUNCTIONS}/${name}/handler.ts`)?.callers ?? [];
    if (!callers.length || callers.some((caller) => !CALLERS[caller])) {
      problems.push(
        `${FUNCTIONS}/${name}/handler.ts has to say who may call it, as callers: ['cron', 'service'].`,
      );
    }
    return { name, part, about: tasks[name], callers, calls: asks(part) };
  });
  const posting = posts(sql, functions, problems);
  const timed = jobs(sql, posting, problems).map((job) => ({
    ...job,
    about: words.jobs[job.name],
  }));
  const others = [...posting]
    .filter(([name]) => !timed.some((job) => job.sql === name))
    .map(([name, calls]) => ({ name, calls, about: words.database[name] }))
    .sort((a, b) => order(a.name, b.name));
  const parts = [...edge.map((f) => f.part), screens, ...packages.map((p) => p.part)];
  const services = outside(parts, table, words, problems);

  const compare = (kind, there, told, where) => {
    for (const name of there.filter((n) => !told[n])) {
      problems.push(`${kind} ${name} has no words in ${where}.`);
    }
    for (const name of Object.keys(told).filter((n) => !there.includes(n))) {
      problems.push(`${where} describes the ${kind.toLowerCase()} ${name}, which isn't there.`);
    }
  };
  compare('Package', names, about, 'the table under "Packages and layers" in docs/architecture.md');
  compare('Function', functions, tasks, 'the table under "Edge Functions" in docs/architecture.md');
  compare(
    'Job',
    timed.map((job) => job.name),
    words.jobs,
    WORDS,
  );
  compare(
    'Database function',
    others.map((other) => other.name),
    words.database,
    `${WORDS}, which has to say when it calls ${unique(others.flatMap((o) => o.calls)).join(', ')}`,
  );
  return {
    packages,
    called: unique([...packages.flatMap((p) => p.calls), ...asks(screens)]),
    functions: edge,
    jobs: timed,
    others,
    schemas: schemas(sql, problems),
    buckets: buckets(sql, problems),
    services,
    problems: unique(problems),
  };
}

/** A cron schedule in words; as it stands when it's none of the shapes used here. */
function when(schedule) {
  if (schedule === '* * * * *') return 'each minute';
  const every = /^\*\/(\d+) \* \* \* \*$/.exec(schedule);
  if (every) return `every ${every[1]} minutes`;
  const daily = /^(\d+) (\d+(?:,\d+)*) \* \* \*$/.exec(schedule);
  if (!daily) return `\`${schedule}\``;
  const times = daily[2]
    .split(',')
    .map((h) => `${h.padStart(2, '0')}:${daily[1].padStart(2, '0')}`);
  return `daily at ${times.join(' and ')} UTC`;
}

/** What a package imports, without what it already gets through another import. */
function direct(packages) {
  const by = new Map(packages.map((p) => [p.name, p]));
  const reach = (name, seen = new Set()) => {
    for (const to of by.get(name)?.imports ?? []) {
      if (!seen.has(to)) reach(to, seen.add(to));
    }
    return seen;
  };
  return (p) =>
    p.imports.filter((to) => !p.imports.some((via) => via !== to && reach(via).has(to)));
}

const id = (kind, name) => `${kind}_${name.replace(/\W/g, '_')}`;
const inCode = (list) => list.map((name) => `\`${name}\``).join(', ');

function page({
  packages,
  called,
  functions,
  jobs: timed,
  others,
  schemas: all,
  buckets: photos,
  services,
}) {
  const modules = all.filter((name) => !['api', 'kernel', 'ops'].includes(name));
  const usedBy = (part) => services.filter((s) => s.usedBy.includes(part)).map((s) => s.name);
  const appServices = services.filter((s) =>
    s.usedBy.some((part) => /^(apps|packages)\//.test(part)),
  );
  const fnServices = services.filter((s) =>
    s.usedBy.some((part) => functions.some((f) => f.name === part)),
  );
  const sqlOnly = timed.filter((job) => !job.calls.length);
  const imports = direct(packages);
  const base = packages.filter((p) => p.layer === 0);
  const features = packages.filter((p) => p.layer !== 0);
  const drawn = (p, among) =>
    imports(p)
      .filter((to) => among.some((other) => other.name === to))
      .map((to) => `    ${id('p', p.name)} --> ${id('p', to)}`);
  const linked = functions.filter(
    (f) =>
      f.calls.length ||
      usedBy(f.name).length ||
      called.includes(f.name) ||
      [...timed, ...others].some((job) => job.calls.includes(f.name)) ||
      functions.some((other) => other.calls.includes(f.name)),
  );
  const alone = functions.filter((f) => !linked.includes(f)).map((f) => f.name);

  const lines = [
    '# Map of the app',
    '',
    "Drawn from the code by `npm run map`. Don't edit it: a test fails when it doesn't match. What each part is for comes from [Architecture](../architecture.md) and `map.json` in this folder.",
    '',
    '## The whole app',
    '',
    '```mermaid',
    'flowchart TB',
    '  people(["Members, moderators and visitors"]) --> app',
    '  subgraph client["On the phone or in the browser"]',
    `    app["The app: screens"] --> packages["${packages.length} packages"]`,
    '  end',
    '  subgraph supabase["Supabase"]',
    '    api["api: the only schema the app can reach"]',
    `    modules[("${modules.join(', ')}")]`,
    '    shared[("kernel: settings, events, job records<br/>ops: health checks, service goals")]',
    `    photos[["Photo storage: ${photos.map((b) => b.name).join(', ')}"]]`,
    '    auth["Sign-in and live updates"]',
    `    functions["${functions.length} Edge Functions"]`,
    `    jobs{{"${timed.length} timed jobs"}}`,
    '  end',
    `  outside["<b>Services that functions use</b><br/>${unique(fnServices.map((s) => s.name)).join('<br/>')}"]`,
    `  appside["<b>Services that the app uses</b><br/>${unique(appServices.map((s) => s.name)).join('<br/>')}"]`,
    '  packages -->|reads and writes| api',
    '  packages -->|photos| photos',
    '  packages --> auth',
    `  packages -->|calls ${called.length}| functions`,
    '  client --> appside',
    '  api --> modules',
    '  modules --> shared',
    '  jobs -->|housekeeping in SQL| modules',
    '  jobs -->|on time| functions',
    '  functions -->|through api| api',
    '  functions --> photos',
    '  functions --> outside',
    '```',
    '',
    '## The packages',
    '',
    `An arrow means "imports". Every feature also builds on the foundation: one arrow stands for all of those. Arrows that follow from others are left out. The table has them all, and [Layer map](layers.md) has the rule.`,
    '',
    '```mermaid',
    'flowchart BT',
    '  subgraph features["Features"]',
    ...features.map((p) => `    ${id('p', p.name)}["${p.name}"]`),
    ...features.flatMap((p) => drawn(p, features)),
    '  end',
    '  subgraph foundation["Foundation: layer 0"]',
    ...base.map((p) => `    ${id('p', p.name)}["${p.name}"]`),
    ...base.flatMap((p) => drawn(p, base)),
    '  end',
    '  features --> foundation',
    '```',
    '',
    '| Layer | Package | What it owns | Imports |',
    '| --- | --- | --- | --- |',
    ...[...packages]
      .sort((a, b) => a.layer - b.layer || order(a.name, b.name))
      .map(
        (p) => `| ${p.layer} | \`${p.name}\` | ${p.about} | ${inCode(p.imports) || 'Nothing'} |`,
      ),
    '',
    '## Work in the background',
    '',
    `Timed jobs start most Edge Functions, and the app calls some.${alone.length ? ` Nothing here calls ${inCode(alone).replaceAll(', ', ' or ')}, so the diagram has no place for it.` : ''}`,
    '',
    '```mermaid',
    'flowchart LR',
    ...timed
      .filter((job) => job.calls.length)
      .map((job) => `  ${id('j', job.name)}{{"${job.name}<br/>${when(job.when)}"}}`),
    ...others.map((o) => `  ${id('o', o.name)}[/"${o.name}"/]`),
    ...linked.map((f) => `  ${id('f', f.name)}["${f.name}"]`),
    ...fnServices.map((s) => `  ${id('s', s.name)}(["${s.name}"])`),
    ...(called.length ? ['  app(["The app"])'] : []),
    ...timed.flatMap((job) => job.calls.map((to) => `  ${id('j', job.name)} --> ${id('f', to)}`)),
    ...others.flatMap((o) => o.calls.map((to) => `  ${id('o', o.name)} --> ${id('f', to)}`)),
    ...called.map((to) => `  app --> ${id('f', to)}`),
    ...functions.flatMap((f) => f.calls.map((to) => `  ${id('f', f.name)} --> ${id('f', to)}`)),
    ...fnServices.flatMap((s) =>
      functions
        .filter((f) => s.usedBy.includes(f.name))
        .map((f) => `  ${id('f', f.name)} --> ${id('s', s.name)}`),
    ),
    '```',
    '',
    '| Edge Function | What it does | Who may call it | Outside services |',
    '| --- | --- | --- | --- |',
    ...functions.map(
      (f) =>
        `| \`${f.name}\` | ${f.about} | ${f.callers.map((c) => CALLERS[c]).join(', ')} | ${usedBy(f.name).join(', ') || 'None'} |`,
    ),
    '',
    '| Timed job | When | What it does | Runs |',
    '| --- | --- | --- | --- |',
    ...timed.map(
      (job) =>
        `| \`${job.name}\` | ${when(job.when)} | ${job.about} | ${job.calls.length ? inCode(job.calls) : `\`${job.sql}\` in the database`} |`,
    ),
    '',
    `${timed.length - sqlOnly.length} jobs call an Edge Function, and ${sqlOnly.length} stay in the database.`,
    ...others.map(
      (o) => `\`${o.name}\` in the database also calls ${inCode(o.calls)}: ${o.about}.`,
    ),
    '',
    '## The database and photos',
    '',
    `- **\`api\`**: the only schema the app can reach. [Who can see and do what](../security/access-rules.md) lists everything in it.`,
    `- **A schema for each module**: ${inCode(modules)}.`,
    '- **`kernel` and `ops`**: settings, events and job records, and health checks and service goals.',
    ...photos.map(
      (b) =>
        `- **Photo bucket \`${b.name}\`**: ${b.open ? "anyone who has a photo's address can open it" : 'private, opened only through the rules'}.`,
    ),
    '',
    '## Outside services',
    '',
    'A test notices a new address in the code. It does not notice a new npm package that calls a service, or an address put together from a setting or a variable: `map.json` has to name those. For what each service receives and whether it is on, see [Integrations](../integrations.md).',
    '',
    '| Service | What for | Used by |',
    '| --- | --- | --- |',
    ...services.map(
      (s) => `| [${s.name}](../integrations.md${s.anchor}) | ${s.what} | ${inCode(s.usedBy)} |`,
    ),
    '',
  ];
  return lines.join('\n');
}

function main(root, args) {
  const app = readApp(root);
  if (app.problems.length) {
    console.error(['The map has gaps:', ...app.problems.map((p) => `- ${p}`)].join('\n'));
    return 1;
  }
  const text = page(app);
  const file = path.join(root, PAGE);
  if (args.includes('--check')) {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return 0;
    console.error(`${PAGE} is out of date. Run: npm run map`);
    return 1;
  }
  fs.writeFileSync(file, text);
  console.log(`Wrote ${PAGE}`);
  return 0;
}

module.exports = { PAGE, main, page, readApp, when };
if (require.main === module)
  process.exit(main(path.resolve(__dirname, '../..'), process.argv.slice(2)));
