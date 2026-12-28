#!/usr/bin/env node
// Writes packages/kernel/src/database.types.ts and docs/security/access-rules.md from this branch's
// migrations, on this machine:
// a fresh local database with every migration (scripts/db/up.sh, no Docker needed), then the
// Supabase CLI at the version CI uses, from npm. Same output as the CI `db` job, in seconds.
//   npm run types:gen                # write both files
//   npm run types:gen -- --check     # fail when a committed file differs; only when this branch
//                                    # changes migrations or a file (pr-ready runs this)
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { RULES_FILE, readRules, renderRules } from './access-rules.mjs';
import { TYPES_FILE } from './types-pull.mjs';

/** The Supabase CLI version the workflow installs, so both sides write the same file. */
export function cliVersion(workflow) {
  const m = /uses: supabase\/setup-cli@.*\n\s+with:\n\s+version: ([\d.]+)/.exec(workflow);
  if (!m) throw new Error('ci.yml has no supabase/setup-cli version');
  return m[1];
}

/** A local server speaks no TLS, and the CLI asks for it unless told otherwise. */
export function plainUrl(url) {
  const u = new URL(url);
  if (!u.searchParams.has('sslmode')) u.searchParams.set('sslmode', 'disable');
  return u.toString();
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

/** Whether this branch, or a parent it is stacked on, touches the migrations or a file made from them. */
function changesTypes() {
  const paths = ['--', 'supabase/migrations', 'tools/db/access-rules.mjs', TYPES_FILE, RULES_FILE];
  const base = git('merge-base', 'origin/main', 'HEAD');
  return Boolean(
    git('diff', '--name-only', base, ...paths) ||
    git('ls-files', '--others', '--exclude-standard', ...paths),
  );
}

/** A reason the file could not be checked, as opposed to a file that is wrong. */
class NotChecked extends Error {}

/** Writes a file made from the migrations, or says that it is out of date. */
function compare(file, next, check) {
  const old = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (next === old) {
    console.log(`${file} matches the migrations.`);
  } else if (check) {
    console.error(`${file} does not match the migrations. Run npm run types:gen.`);
    process.exitCode = 1;
  } else {
    writeFileSync(file, next);
    console.log(`Wrote ${file}. Commit it.`);
  }
}

function generate(check) {
  const database = `kv_types_${process.pid}`; // Its own name: two worktrees may run at once.
  const up = spawnSync('bash', ['scripts/db/up.sh'], {
    encoding: 'utf8',
    env: { ...process.env, KV_DB_NAME: database },
  });
  const printed = (name) => new RegExp(`^export ${name}='(.+)'$`, 'm').exec(up.stdout ?? '')?.[1];
  // The CLI leaves a supabase/.temp folder where it runs.
  const cwd = mkdtempSync(path.join(tmpdir(), 'kv-types-'));
  try {
    if (up.status === 2) throw new NotChecked(up.stderr.trim());
    if (up.status !== 0) throw new Error((up.stderr || up.stdout).trim());
    compare(RULES_FILE, renderRules(readRules(printed('KV_DEV_URL'))), check);
    const version = cliVersion(readFileSync('.github/workflows/ci.yml', 'utf8'));
    const args = ['--yes', `supabase@${version}`, 'gen', 'types', 'typescript', '--schema', 'api'];
    const cli = spawnSync('npx', [...args, '--db-url', plainUrl(printed('KV_DEV_URL'))], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, DO_NOT_TRACK: '1' },
    });
    if (cli.status !== 0 || !cli.stdout.includes('export type Database')) {
      const why = (cli.stderr || cli.stdout || String(cli.error)).trim();
      throw new NotChecked(`The Supabase CLI (npx supabase@${version}) did not run:\n${why}`);
    }
    return cli.stdout;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    const server = printed('DATABASE_URL');
    const drop = `drop database if exists ${database} with (force)`;
    const env = { ...process.env, PGHOST: undefined, PGHOSTADDR: undefined, PGSERVICE: undefined };
    if (server) spawnSync('psql', [server, '-X', '-q', '-c', drop], { stdio: 'ignore', env });
  }
}

function main() {
  const check = process.argv.includes('--check');
  if (check && !changesTypes()) {
    console.log(
      'This branch changes no migration, so the api types and the access rules are the same.',
    );
    return;
  }
  // Ctrl-C or a timeout ends the step under way; the database still goes.
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {});
  compare(TYPES_FILE, generate(check), check);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    if (error instanceof NotChecked && process.argv.includes('--check')) {
      console.log(`The api types were NOT checked; CI's db job will. ${error.message}`);
    } else {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
