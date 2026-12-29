// Stacked branches: a PR built on another open PR's branch.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';

import { ACCESS_PAGE, lostRules } from './access-page.mjs';

const MAX = 64 * 1024 * 1024;
const run = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: MAX }).trim();
const ok = (...args) => {
  try {
    execFileSync('git', args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

/**
 * The branch this one is stacked on: the closest remote branch whose tip is in
 * HEAD's history and not yet in main. Falls back to `main`. `git` is injectable
 * for tests: { refs(), isAncestor(a, b), distance(a, b), sameCommit(a, b) }.
 */
export function stackBase({ main = 'origin/main', current = '', git = realGit() } = {}) {
  let best = main;
  let bestDistance = Infinity;
  for (const ref of git.refs()) {
    if (ref === main || ref === 'origin/HEAD' || ref === `origin/${current}`) continue;
    if (git.sameCommit(ref, 'HEAD')) continue;
    if (!git.isAncestor(ref, 'HEAD') || git.isAncestor(ref, main)) continue;
    const d = git.distance(ref, 'HEAD');
    if (d < bestDistance) {
      best = ref;
      bestDistance = d;
    }
  }
  return best;
}

export function realGit() {
  return {
    refs: () =>
      run('for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin')
        .split('\n')
        .filter(Boolean),
    isAncestor: (a, b) => ok('merge-base', '--is-ancestor', a, b),
    distance: (a, b) => Number(run('rev-list', '--count', `${a}..${b}`)),
    sameCommit: (a, b) => run('rev-parse', a) === run('rev-parse', b),
  };
}

// What CI runs from the package.json files: its own commands, what they call in the workspaces, and
// what npm runs around an install. The list of workspaces says which ones they reach. A change to one changes what a check means.
const CI_COMMANDS = [
  ...['lint', 'lint:cycles', 'lint:db', 'format:check', 'typecheck', 'i18n:check'],
  ...['test', 'build', 'export', 'pr-gates', 'install', 'prepare'],
  // Expo runs these around a build. The first one checks which database it uses.
  ...['pre-install', 'post-install', 'on-success', 'on-error', 'on-complete', 'on-cancel'].map(
    (when) => `eas-build-${when}`,
  ),
  // Which database they start or build the app with.
  ...['dev', 'live', 'build:dev', 'build:live', 'build:testflight', 'setup:keys'],
];

/** The commands CI runs, as a package.json has them at a commit. */
function ciCommands(ref, path) {
  if (!ok('cat-file', '-e', `${ref}:${path}`)) return 'gone';
  try {
    // A link shows as its target's name here, which could be written to look like the old file.
    if (!run('ls-tree', ref, '--', path).startsWith('100')) return `not a file at ${ref}`;
    // With a name and exports of its own, a package.json answers for the package of that name.
    const {
      scripts = {},
      workspaces,
      name,
      exports,
      imports,
    } = JSON.parse(run('show', `${ref}:${path}`));
    const names = CI_COMMANDS.flatMap((one) => [`pre${one}`, one, `post${one}`]);
    const commands = names.map((one) => scripts[one] ?? null);
    return JSON.stringify([workspaces, name, exports, imports, ...commands]);
  } catch {
    return `unreadable at ${ref}`;
  }
}

/**
 * The `pg` package and all it needs, as package-lock.json has them at a commit. The hosted jobs
 * hand it the database's address.
 */
function databaseDriver(ref) {
  try {
    const { packages } = JSON.parse(run('show', `${ref}:package-lock.json`));
    // npm tidies a path, follows links and takes the last of two that end up the same, so every
    // entry has to be written the usual way.
    const names = String.raw`node_modules\/(@[^/]+\/)?[^/]+`;
    const ours = String.raw`(apps|packages)\/[\w-][\w.-]*`;
    const usual = new RegExp(`^(${ours}|(${ours}\\/)?${names}(\\/${names})*)$`);
    for (const [key, one] of Object.entries(packages)) {
      const strange = key && (posix.normalize(key) !== key || !usual.test(key));
      if (strange || (one.link && !new RegExp(`^${ours}$`).test(one.resolved))) {
        return `odd at ${ref}`;
      }
    }
    const found = new Map();
    const add = (from, name) => {
      // Where Node looks: beside the package that asks, then further and further up.
      let at = from;
      while (at && !packages[`${at}/node_modules/${name}`]) {
        at = at.includes('/node_modules/') ? at.slice(0, at.lastIndexOf('/node_modules/')) : '';
      }
      const key = at ? `${at}/node_modules/${name}` : `node_modules/${name}`;
      const one = packages[key];
      if (!one || found.has(key)) return;
      found.set(key, [one.version, one.resolved, one.integrity, one.link]);
      const needs = { ...one.dependencies, ...one.optionalDependencies, ...one.peerDependencies };
      for (const need of Object.keys(needs)) add(key, need);
    };
    add('', 'pg');
    return JSON.stringify([...found].sort(([a], [b]) => (a < b ? -1 : 1)));
  } catch {
    return `unreadable at ${ref}`;
  }
}

const lineCount = (ref, path) =>
  ok('cat-file', '-e', `${ref}:${path}`) ? run('show', `${ref}:${path}`).split('\n').length : 0;

/** A file as it is at a commit; empty when it isn't there. */
export const contentAt = (ref, path) =>
  ok('cat-file', '-e', `${ref}:${path}`) ? `${run('show', `${ref}:${path}`)}\n` : '';

/** The same to the byte, spaces at both ends included; undefined when it isn't there. */
export const rawContentAt = (ref, path) =>
  ok('cat-file', '-e', `${ref}:${path}`)
    ? execFileSync('git', ['show', `${ref}:${path}`], { encoding: 'utf8', maxBuffer: MAX })
    : undefined;

const isCode = (path) => /\.([cm]?[jt]sx?|sql|sh)$/.test(path);

/** The lines a branch adds, changes or takes out, for the files whose content a rule reads. */
function changedText(start, head, path) {
  if (!/^supabase\/(migrations|functions)\//.test(path)) return undefined;
  const literal = `:(literal)${path}`;
  const lines = run('diff', '--text', '-U0', '--no-renames', start, head, '--', literal).split(
    '\n',
  );
  return lines
    .slice(lines.findIndex((line) => line.startsWith('@@')))
    .filter((line) => /^[+-]/.test(line))
    .map((line) => line.slice(1))
    .join('\n');
}

/** What git prints, byte for byte: latin1 keeps each byte as one character. */
const bytes = (...args) =>
  execFileSync('git', args, { encoding: 'latin1', maxBuffer: MAX, env: PLAIN });
const PLAIN = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^GIT_(DIFF_OPTS|\w+_PATHSPECS)$/.test(name)),
);

/**
 * One hash for what a branch changes, whatever main did meanwhile elsewhere: each file's diff with
 * ten lines around every change. Line numbers stay out, so bringing a branch up to date keeps the
 * hash. Where the same lines stand in the file more than once, it counts which ones changed.
 * A reviewer's computer and GitHub's have to get the same one, so nothing depends on git's settings.
 */
export function changeHash(base, head) {
  const start = run('merge-base', base, head);
  const diff = [
    ...['-c', 'diff.suppressBlankEmpty=false', '-c', 'core.quotePath=true', 'diff'],
    ...['--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--no-relative', '--text'],
    ...['--src-prefix=a/', '--dst-prefix=b/', '--diff-algorithm=myers', '--indent-heuristic'],
    ...['--inter-hunk-context=0', '--submodule=short', '--ignore-submodules=none', '-O/dev/null'],
  ];
  const hash = createHash('sha256');
  const names = bytes(...diff, '--name-only', '--no-renames', '-z', start, head).split('\0');
  for (const name of names.filter(Boolean)) {
    const path = Buffer.from(name, 'latin1').toString();
    if (path.includes('\uFFFD')) throw new Error(`A file's name isn't plain text: ${path}`);
    const lines = bytes(...diff, '-U10', start, head, '--', `:(literal)${path}`).split('\n');
    const old = ok('cat-file', '-e', `${start}:${path}`)
      ? bytes('cat-file', '-p', `${start}:${path}`).split('\n')
      : [];
    lines.forEach((line, i) => {
      if (line.startsWith('index ')) return;
      const at = /^@@ -(\d+)\S* \+\S+ @@/.exec(line);
      hash.update(
        at ? `@@ ${timesBefore(old, lines, i, Number(at[1]) - 1)}\n` : `${line}\n`,
        'latin1',
      );
    });
  }
  return hash.digest('hex').slice(0, 32);
}

/** How often the lines a hunk starts from stand in the old file before the hunk. */
function timesBefore(old, lines, header, position) {
  let end = lines.findIndex((line, i) => i > header && line.startsWith('@@ '));
  if (end === -1) end = lines.length;
  const from = lines.slice(header + 1, end).filter((line) => /^[ -]/.test(line));
  if (!from.length) return 0;
  let count = 0;
  for (let i = 0; i < position; i++) {
    if (from.every((line, k) => old[i + k] === line.slice(1))) count++;
  }
  return count;
}

/** Every file's path in a commit. */
export const filesAt = (commit) =>
  run('ls-tree', '-r', '--name-only', '-z', commit).split('\0').filter(Boolean);

/**
 * What a branch changes since it left the base, for the PR gates:
 * [{ path, from, added, deleted, existed, ciCommands, text, lost, driver, link }]. `from` is the old name of a file that
 * moved, `existed` says the base had the file, and `ciCommands` that a package.json changes what CI
 * runs; `text` holds the changed lines of a migration or a server function, and `lost` what the page of
 * access rules no longer protects. `driver` says that package-lock.json changes the package that
 * talks to the database, and `link` that the file is only a link to another. Names come
 * NUL-separated, so no character in one can hide it from a rule.
 */
export function changedLines(base, head = 'HEAD') {
  const start = run('merge-base', base, head);
  const had = new Set(filesAt(start));
  const parts = run('diff', '--numstat', '-z', start, head).split('\0');
  const files = [];
  while (parts.length) {
    const entry = parts.shift();
    if (!entry) continue;
    // The name is all that follows the second tab: it can hold tabs itself.
    let [, added, deleted, name] = /^(\S+)\t(\S+)\t([^]*)$/.exec(entry);
    // A moved file has an empty name here; its old and new names follow.
    const from = name ? undefined : parts.shift();
    const path = name || parts.shift();
    const old = from ?? path;
    if (added === '-' && isCode(path)) {
      // One odd byte makes git call code binary and count no lines. Count the whole file, both ways.
      added = lineCount(head, path);
      deleted = lineCount(start, old);
    }
    const existed = had.has(old);
    files.push({
      path,
      from,
      // Other binary files show "-"; they do not count as lines.
      added: Number(added) || 0,
      deleted: Number(deleted) || 0,
      existed,
      text: changedText(start, head, path),
      lost:
        old === ACCESS_PAGE || path === ACCESS_PAGE
          ? lostRules(contentAt(start, ACCESS_PAGE), contentAt(head, ACCESS_PAGE))
          : undefined,
      link: run('ls-tree', head, '--', `:(literal)${path}`).startsWith('120000'),
      driver:
        [old, path].includes('package-lock.json') && databaseDriver(start) !== databaseDriver(head),
      ciCommands:
        existed &&
        /(^|\/)package\.json$/.test(old) &&
        ciCommands(start, old) !== ciCommands(head, old),
    });
  }
  return files;
}

export function isClean() {
  return run('status', '--porcelain') === '';
}

export { run as git };
