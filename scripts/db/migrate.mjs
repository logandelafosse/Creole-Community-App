#!/usr/bin/env node
// Applies supabase/migrations/ to the hosted dev or prod project.
//
//   node scripts/db/migrate.mjs status|plan|apply|verify --env dev|prod [--confirm <prod-ref>]
//
// --env local (SUPABASE_LOCAL_DB_URL on this machine only) is what
// npm run db:test uses; KV_DB_STANDINS=1 there stands in pg_cron and pg_net.
//
// Reads SUPABASE_<ENV>_REF and SUPABASE_<ENV>_DB_URL (and, for the exposed
// schema check, SUPABASE_<ENV>_URL and SUPABASE_<ENV>_PUBLISHABLE_KEY).
// Refuses a URL for another project. Prod apply needs the prod ref typed back.
// Needs psql. Never prints passwords.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import {
  checkTarget,
  envNames,
  exposedFromError,
  parseFileName,
  planMigrations,
  redact,
  withStandins,
} from '../../tools/db/migrate-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIGRATIONS = path.join(root, 'supabase/migrations');
const TRACKING = 'supabase_migrations.schema_migrations';

function fail(message) {
  console.error(redact(message));
  process.exit(1);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--env') opts.env = rest[++i];
    else if (rest[i] === '--confirm') opts.confirm = rest[++i];
    else fail(`Unknown argument: ${rest[i]}`);
  }
  return { command, ...opts };
}

function psql(url, sql) {
  const res = spawnSync('psql', [url, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'], {
    input: sql,
    encoding: 'utf8',
    env: { ...process.env, PGCONNECT_TIMEOUT: '15' },
  });
  if (res.error) fail(`Could not run psql: ${res.error.message}`);
  if (res.status !== 0) fail(`psql failed:\n${res.stderr}`);
  return res.stdout.trim();
}

function localFiles() {
  return readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((file) => {
      const parsed = parseFileName(file);
      if (!parsed) fail(`Bad migration file name: ${file}`);
      return { ...parsed, file, sql: readFileSync(path.join(MIGRATIONS, file), 'utf8') };
    });
}

function appliedMigrations(url) {
  if (psql(url, `select to_regclass('${TRACKING}') is not null;`) !== 't') return [];
  const out = psql(
    url,
    `select coalesce(json_agg(json_build_object('version', version,
       'sql', coalesce(array_to_string(statements, E'\\n'), '')) order by version), '[]'::json)
     from ${TRACKING};`,
  );
  return JSON.parse(out || '[]');
}

function dollarTag(sql) {
  let tag = 'kvmig';
  while (sql.includes(`$${tag}$`)) tag += 'x';
  return `$${tag}$`;
}

function applyOne(url, f, standins) {
  const body = standins ? withStandins(f.sql) : f.sql;
  const q = dollarTag(f.sql);
  psql(
    url,
    [
      'begin;',
      'create schema if not exists supabase_migrations;',
      `create table if not exists ${TRACKING} (version text primary key, statements text[], name text);`,
      body,
      `insert into ${TRACKING} (version, name, statements) values ('${f.version}', '${f.name}', array[${q}${f.sql}${q}]);`,
      'commit;',
    ].join('\n'),
  );
}

async function confirmProd(ref, given) {
  if (given !== undefined) return given === ref;
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Applying to PROD. Type the prod project ref to continue: ');
  rl.close();
  return answer.trim() === ref;
}

async function exposedSchemas(env) {
  const names = envNames(env);
  const url = process.env[names.apiUrl];
  const key = process.env[names.publishableKey];
  if (!url || !key) return { skipped: `${names.apiUrl} or ${names.publishableKey} not set` };
  const res = await fetch(`${url.replace(/\/$/, '')}/rest/v1/`, {
    headers: { apikey: key, 'Accept-Profile': 'kv_no_such_schema' },
  });
  const body = await res.json().catch(() => null);
  return { schemas: exposedFromError(body) };
}

async function verify(env, url) {
  if (env === 'local') console.log('Exposed schema check skipped: local database.');
  const rows = psql(url, readFileSync(path.join(root, 'scripts/db/verify.sql'), 'utf8'));
  const issues = rows ? rows.split('\n') : [];
  const exposed = env === 'local' ? { local: true } : await exposedSchemas(env);
  if (exposed.local) {
    // nothing to check
  } else if (exposed.skipped) console.log(`Exposed schema check skipped: ${exposed.skipped}.`);
  else if (!exposed.schemas) issues.push('exposed_schemas|could not read the list');
  else if (exposed.schemas.join(',') !== 'api') {
    issues.push(`exposed_schemas|${exposed.schemas.join(', ')} (expected only api)`);
  }
  if (issues.length) fail(`Verify failed:\n${issues.join('\n')}`);
  console.log('Verify passed.');
}

async function main() {
  const { command, env, confirm } = parseArgs(process.argv.slice(2));
  if (!['status', 'plan', 'apply', 'verify'].includes(command ?? '')) {
    fail('Usage: migrate.mjs status|plan|apply|verify --env dev|prod [--confirm <prod-ref>]');
  }
  const names = envNames(env ?? '');
  const ref = process.env[names.ref];
  const url = process.env[names.dbUrl];
  const problems = checkTarget(env, ref, url);
  if (problems.length) fail(problems.join('\n'));
  if (command === 'apply' && env === 'prod') {
    if (confirm !== undefined ? confirm !== ref : !process.stdin.isTTY) {
      fail(
        'Stopped: prod needs the prod project ref, typed at the prompt or given with --confirm.',
      );
    }
  }
  console.log(`Target: ${env}${ref ? ` (${ref})` : ''} ${redact(url)}`);

  if (command === 'verify') return verify(env, url);

  const files = localFiles();
  const plan = planMigrations(files, appliedMigrations(url));
  if (command === 'status') {
    const pending = new Set(plan.pending.map((f) => f.version));
    for (const f of files) {
      console.log(`${pending.has(f.version) ? 'pending' : 'applied'}  ${f.file}`);
    }
  }
  if (plan.problems.length) fail(plan.problems.join('\n'));
  if (command === 'status') return;
  if (plan.pending.length === 0) return console.log('Nothing to apply.');
  console.log(`Will apply ${plan.pending.length}:`);
  for (const f of plan.pending) console.log(`  ${f.file}`);
  if (command === 'plan') return;

  if (env === 'prod' && !(await confirmProd(ref, confirm))) {
    fail('Stopped: prod needs the prod project ref, typed at the prompt or given with --confirm.');
  }
  const standins = env === 'local' && process.env.KV_DB_STANDINS === '1';
  for (const f of plan.pending) {
    applyOne(url, f, standins);
    console.log(`applied  ${f.file}`);
  }
  console.log('Done. Run verify next.');
}

main().catch((err) => fail(err?.stack ?? String(err)));
