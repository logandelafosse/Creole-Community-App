/**
 * Writes docs/architecture/map.md: the whole app on one page, drawn from what defines it.
 * Usage: npm run map [-- --check]
 *
 * Read from the code: the packages and what they import, the Edge Functions, who may call each and
 * what each calls, the timed jobs, the database schemas and the photo buckets. Written by hand: what
 * a package or a function is for (the tables in docs/architecture.md), and what a job and an outside
 * service are for (docs/architecture/map.json). A part of the app with no words, or words for a part
 * that is gone, is a problem, and so is code that reaches an outside address nobody named.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PAGE = 'docs/architecture/map.md';
const CALLERS = {
  cron: 'a timed job',
  service: 'the server',
  member: 'a signed-in person',
  visitor: 'anyone',
};
// Addresses that code holds without calling them.
const NOT_REAL = /(^|\.)(example(\.(com|org))?|localhost|invalid|test)$/;

const unique = (list) => [...new Set(list)].sort();

function sources(root, changes) {
  const kept = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
    .split('\0')
    .filter((file) => file && fs.existsSync(path.join(root, file)));
  const files = unique([...kept, ...Object.keys(changes)]);
  const read = (file) => changes[file] ?? fs.readFileSync(path.join(root, file), 'utf8');
  /** A folder's own code, or one file of it, without its tests and comments. */
  const code = (folder, only) =>
    files
      .filter((file) => (only ? file === `${folder}/${only}` : file.startsWith(`${folder}/`)))
      .filter((file) => /\.(ts|tsx|js|jsx)$/.test(file))
      .filter(
        (file) => !/(^|\/)(__tests__|__mocks__|testing)\/|[._]test\.|\.config\.js$/.test(file),
      )
      .map((file) => read(file).replace(/\/\*[^]*?\*\/|(?<!:)\/\/.*$/gm, ''))
      .join('\n');
  const folders = (parent) =>
    unique(
      files
        .filter((file) => file.startsWith(`${parent}/`))
        .map((file) => file.slice(parent.length + 1).split('/'))
        .filter((parts) => parts.length > 1)
        .map(([name]) => name),
    );
  const sql = files
    .filter((file) => /^supabase\/migrations\/\d+_.*\.sql$/.test(file))
    .sort()
    .map((file) => read(file).replace(/^\s*--.*$/gm, ''))
    .join('\n');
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

/** The timed jobs that are left after every migration has run, and what each one runs. */
function jobs(sql, functions, problems) {
  const found = new Map();
  const calls = sql.match(/\bcron\s*\.\s*(schedule|unschedule|alter_job)\s*\(/gi) ?? [];
  let understood = 0;
  const statement =
    /\bcron\.(schedule|unschedule)\s*\(\s*'([\w-]+)'\s*(?:,\s*'([^']+)'\s*,\s*(?:'((?:[^']|'')*)'|\$(\w*)\$([^]*?)\$\5\$)\s*)?\)/gi;
  for (const [, verb, name, when, quoted, , dollar] of sql.matchAll(statement)) {
    understood++;
    if (/^un/i.test(verb)) found.delete(name);
    else found.set(name, { name, when, runs: (quoted ?? dollar ?? '').replaceAll("''", "'") });
  }
  if (understood !== calls.length) {
    problems.push(
      `${calls.length - understood} of the migrations' cron calls can't be read. Write them as cron.schedule('name', 'schedule', 'sql').`,
    );
  }
  for (const job of found.values()) {
    const starts = /\b([a-z_]+\.[a-z_]+)\s*\(/i.exec(job.runs)?.[1];
    // The newest definition of the function that the job runs says which Edge Function it calls.
    const parts = sql.split(new RegExp(`create (?:or replace )?function ${starts}\\s*\\(`, 'i'));
    const body = parts.length > 1 ? parts.at(-1).split(/\n\$\w*\$;/)[0] : '';
    job.sql = starts;
    job.calls = functions.filter((name) => new RegExp(`['/]${name}'`).test(body));
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The photo buckets, and whether anyone who has a photo's address can open it. */
function buckets(sql, problems) {
  const found = new Map();
  for (const [, columns, rows] of sql.matchAll(
    /insert into storage\.buckets\s*(\([^)]*\))?([^;]*?)(?:on conflict|;)/gi,
  )) {
    const values = [...rows.matchAll(/\('([\w-]+)', '[\w-]+'(?:, (true|false))?/gi)];
    if (!/^\(id, name(, public|\))/i.test(columns ?? '') || !values.length) {
      problems.push(
        "A migration adds a photo bucket in a way this can't read. Use (id, name, public).",
      );
    }
    // The form without `public` is for the bare database that tests use.
    for (const [, name, open] of values) if (open) found.set(name, /true/i.test(open));
  }
  for (const [statement] of sql.matchAll(/(?:update|delete from) storage\.buckets[^;]*/gi)) {
    const change =
      /^update storage\.buckets\s+set public = (true|false)\s+where id = '([\w-]+)'\s*$/i;
    const [, open, name] = change.exec(statement) ?? [];
    if (name) found.set(name, open === 'true');
    else problems.push("A migration changes a photo bucket in a way this can't read.");
  }
  return [...found]
    .map(([name, open]) => ({ name, open }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Everything the page shows, and `problems`: what has no words, or words with nothing behind them.
 * `changes` holds the text of files as if they were different, for the tests.
 */
function readApp(root, changes = {}) {
  const { read, code, folders, sql } = sources(root, changes);
  const problems = [];
  const words = JSON.parse(read('docs/architecture/map.json'));
  const guide = read('docs/architecture.md');
  const layers = JSON.parse(read('docs/architecture/layers.json')).packages;

  const about = described(guide, '## Packages and layers', 'Package', 'What it owns');
  const names = folders('packages');
  const functions = folders('supabase/functions').filter((name) => !name.startsWith('_'));
  // The Edge Functions that a part calls: the first argument of each invoke(), a name or a constant.
  const asks = (part, text) => {
    const called = [
      ...text.matchAll(/(?<!functions\.)\binvoke(?:<[^>]*>)?\(\s*(?:'([\w-]+)'|(\w+))/g),
    ];
    return unique(
      called.map(([, name, constant]) => {
        const to = name ?? new RegExp(`const ${constant} = '([\\w-]+)'`).exec(text)?.[1];
        if (!functions.includes(to)) {
          problems.push(`${part} calls "${to ?? constant}", and no Edge Function has that name.`);
        }
        return to;
      }),
    ).filter((to) => functions.includes(to));
  };
  const text = new Map(names.map((name) => [name, code(`packages/${name}/src`)]));
  const packages = names.map((name) => ({
    name,
    layer: layers[name]?.layer,
    about: about[name],
    imports: unique(
      [...text.get(name).matchAll(/from '@kv\/([\w-]+)(?:\/[\w-]+)?'/g)].map(([, to]) => to),
    ).filter((to) => to !== name),
    // The kernel's own invoke() is the one that all the others go through.
    calls: name === 'kernel' ? [] : asks(`packages/${name}`, text.get(name)),
  }));

  const tasks = described(guide, '### Edge Functions', 'Function', 'What it does');
  const own = new Map(functions.map((name) => [name, code(`supabase/functions/${name}`)]));
  const edge = functions.map((name) => {
    const callers = /\bcallers: \[([^\]]*)\]/.exec(own.get(name))?.[1].match(/\w+/g) ?? [];
    if (!callers.length || callers.some((caller) => !CALLERS[caller])) {
      problems.push(
        `supabase/functions/${name} doesn't say who may call it in a way this can read.`,
      );
    }
    return {
      name,
      about: tasks[name],
      callers,
      calls: asks(name, own.get(name)),
    };
  });

  const timed = jobs(sql, functions, problems).map((job) => ({
    ...job,
    about: words.jobs[job.name],
  }));
  const schemas = unique(
    [...sql.matchAll(/create schema (?:if not exists )?([a-z_]+)/gi)].map(([, s]) => s),
  );

  const photos = buckets(sql, problems);

  const parts = new Set([...functions, ...names.map((name) => `packages/${name}`), 'apps/mobile']);
  const services = Object.entries(words.services).map(([name, service]) => ({ name, ...service }));
  for (const service of services) {
    for (const user of service.usedBy.filter((part) => !parts.has(part))) {
      problems.push(
        `docs/architecture/map.json: "${service.name}" is used by "${user}", which isn't there.`,
      );
    }
  }
  // A function's own code, and the shared files that it imports.
  const shared = (file) => code('supabase/functions/_shared', `${file}.ts`);
  const withShared = (name) => {
    const seen = new Map();
    const add = (content, pattern) => {
      for (const [, file] of content.matchAll(pattern)) {
        if (seen.has(file)) continue;
        seen.set(file, shared(file));
        add(seen.get(file), /from '\.\/([\w-]+)\.ts'/g);
      }
    };
    add(own.get(name), /from '\.\.\/_shared\/([\w-]+)\.ts'/g);
    return [own.get(name), ...seen.values()].join('\n');
  };
  const screens = code('apps/mobile');
  const everything = [
    ...functions.map((name) => [name, withShared(name)]),
    ...names.map((name) => [`packages/${name}`, text.get(name)]),
    ['apps/mobile', screens],
  ];
  const WORDS = 'docs/architecture/map.json';
  const links = words.links ?? {};
  const reached = new Set();
  for (const [part, content] of everything) {
    for (const [, host] of content.matchAll(/https?:\/\/([\w-]+(?:\.[\w-]+)+)/g)) {
      if (NOT_REAL.test(host)) continue;
      reached.add(host);
      const service = services.find((s) => s.hosts?.includes(host));
      if (!service && !links[host]) {
        problems.push(`${part} has the address ${host}. Name its service in ${WORDS}.`);
      } else if (service && !service.usedBy.includes(part)) {
        problems.push(`${WORDS}: "${service.name}" doesn't say that ${part} uses it.`);
      }
    }
  }
  for (const host of [...services.flatMap((s) => s.hosts ?? []), ...Object.keys(links)]) {
    if (!reached.has(host)) problems.push(`${WORDS}: no code has the address ${host}.`);
  }

  const compare = (kind, there, told, where) => {
    for (const name of there.filter((n) => !told[n]))
      problems.push(`${kind} ${name} has no words in ${where}.`);
    for (const name of Object.keys(told).filter((n) => !there.includes(n))) {
      problems.push(`${where} describes the ${kind.toLowerCase()} ${name}, which isn't there.`);
    }
  };
  compare('Package', names, about, 'docs/architecture.md, "Packages and layers"');
  compare('Function', functions, tasks, 'docs/architecture.md, "Edge Functions"');
  compare(
    'Job',
    timed.map((job) => job.name),
    words.jobs,
    'docs/architecture/map.json',
  );
  return {
    packages,
    called: unique([...packages.flatMap((p) => p.calls), ...asks('apps/mobile', screens)]),
    functions: edge,
    jobs: timed,
    schemas,
    buckets: photos,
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

function page({ packages, called, functions, jobs: timed, schemas, buckets: photos, services }) {
  const modules = schemas.filter((name) => !['api', 'kernel', 'ops'].includes(name));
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
      timed.some((job) => job.calls.includes(f.name)) ||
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
    '    api["api: the only way in for the app"]',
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
    '  packages --> appside',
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
    `An arrow means "imports". Every package can also import the foundation, and those arrows are left out, like the ones that follow from others. The table has them all, and [Layer map](layers.md) has the rule.`,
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
      .sort((a, b) => a.layer - b.layer || a.name.localeCompare(b.name))
      .map(
        (p) => `| ${p.layer} | \`${p.name}\` | ${p.about} | ${inCode(p.imports) || 'Nothing'} |`,
      ),
    '',
    '## Work in the background',
    '',
    `Timed jobs start most Edge Functions, and the app calls some.${alone.length ? ` Nothing in this repository calls ${inCode(alone)}, so the diagram leaves them out.` : ''}`,
    '',
    '```mermaid',
    'flowchart LR',
    ...timed
      .filter((job) => job.calls.length)
      .map((job) => `  ${id('j', job.name)}{{"${job.name}<br/>${when(job.when)}"}}`),
    ...linked.map((f) => `  ${id('f', f.name)}["${f.name}"]`),
    ...fnServices.map((s) => `  ${id('s', s.name)}(["${s.name}"])`),
    ...(called.length ? ['  app(["The app"])'] : []),
    ...timed.flatMap((job) => job.calls.map((to) => `  ${id('j', job.name)} --> ${id('f', to)}`)),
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
    '| Service | What for | Used by |',
    '| --- | --- | --- |',
    ...[...services]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((s) => `| ${s.name} | ${s.what} | ${inCode(s.usedBy)} |`),
    '',
    'Whether each one is turned on is in [Integrations](../integrations.md).',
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
