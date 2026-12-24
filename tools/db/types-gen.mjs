#!/usr/bin/env node
// Writes packages/kernel/src/database.types.ts from this branch's migrations, on this machine:
// a fresh local database with every migration (scripts/db/up.sh, no Docker needed), then the
// Supabase CLI at the version CI uses, from npm. Same output as the CI `db` job, in seconds.
//   npm run types:gen                # write the file
//   npm run types:gen -- --check     # fail when the committed file differs; only when this branch
//                                    # changes migrations (npm run pr-ready runs this)
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { stackBase } from '../../.agents/scripts/lib/stack.mjs';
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

function changesMigrations() {
  const base = git('merge-base', stackBase({ current: git('branch', '--show-current') }), 'HEAD');
  const tracked = git('diff', '--name-only', base, '--', 'supabase/migrations');
  const added = git('ls-files', '--others', '--exclude-standard', '--', 'supabase/migrations');
  return Boolean(tracked || added);
}

function main() {
  const check = process.argv.includes('--check');
  if (check && !changesMigrations()) {
    console.log('No migration changed on this branch, so the api types are the same.');
    return;
  }
  const up = spawnSync('bash', ['scripts/db/up.sh'], {
    encoding: 'utf8',
    // A name of its own, so runs in two worktrees don't drop each other's database.
    env: { ...process.env, KV_DB_NAME: `kv_types_${process.pid}` },
  });
  const url = /^export KV_DEV_URL='(.+)'$/m.exec(up.stdout ?? '')?.[1];
  if (up.status !== 0 || !url) {
    const why = (up.stderr || up.stdout).trim();
    if (check && /no Postgres server binaries/.test(why)) {
      console.log(`Not checked: ${why} CI's db job checks the api types.`);
      return;
    }
    throw new Error(why);
  }
  const version = cliVersion(readFileSync('.github/workflows/ci.yml', 'utf8'));
  const cli = ['--yes', `supabase@${version}`, 'gen', 'types', 'typescript'];
  // The CLI leaves a supabase/.temp folder where it runs.
  const cwd = mkdtempSync(path.join(tmpdir(), 'kv-types-'));
  let next;
  try {
    next = execFileSync('npx', [...cli, '--db-url', plainUrl(url), '--schema', 'api'], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, DO_NOT_TRACK: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    const server = /^export DATABASE_URL='(.+)'$/m.exec(up.stdout)[1];
    const drop = `drop database if exists kv_types_${process.pid} with (force)`;
    spawnSync('psql', [server, '-X', '-q', '-c', drop], { stdio: 'ignore' });
  }
  if (!next.includes('export type Database')) throw new Error(`No types in the output:\n${next}`);
  if (next === readFileSync(TYPES_FILE, 'utf8')) {
    console.log(`${TYPES_FILE} matches the migrations.`);
  } else if (check) {
    console.error(`${TYPES_FILE} does not match the migrations. Run npm run types:gen.`);
    process.exitCode = 1;
  } else {
    writeFileSync(TYPES_FILE, next);
    console.log(`Wrote ${TYPES_FILE}. Commit it.`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(String(error.stderr || error.message));
    process.exitCode = 1;
  }
}
