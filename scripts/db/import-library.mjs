#!/usr/bin/env node
// Loads the library's resources and the directory's organizations from a file
// in this repo into a project, after the migrations.
//
//   node scripts/db/import-library.mjs --env dev|prod|local [--file <export.json>] [--confirm <prod-ref>]
//
// The file (default data/library/nouzot.json) is a Nouzòt export
// (docs/agents/functions.md). It goes through sources.record_import, the same
// import sync-sources runs, so it needs neither the functions nor their
// secrets. Running it again updates rows by external id and adds no duplicates.
// All or nothing: one refused row, or announcing turned on, and nothing changes.
//
// Same environment and checks as bootstrap.mjs. In the cloud, agents run
// it through GitHub (docs/agents/hosted-jobs.md).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { exportProblems, parseImportArgs } from '../../tools/db/library-lib.mjs';
import { checkTarget, envNames, redact } from '../../tools/db/migrate-lib.mjs';
import { loadEnvFile, pgConfig, pgErrorText } from '../../tools/db/pg-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

async function confirmProd(ref, given) {
  if (given !== undefined) return given === ref;
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Writing to PROD. Type the prod project ref to continue: ');
  rl.close();
  return answer.trim() === ref;
}

async function load(client, doc) {
  const ready = await client.query(`select to_regclass('library.languages') is not null as ok`);
  if (!ready.rows[0].ok) {
    throw new Error('This project is missing migration 0087. Run migrate.mjs apply first.');
  }
  await client.query('begin');
  const { rows } = await client.query(
    `select * from sources.record_import('nouzot', $1::jsonb, null)`,
    [JSON.stringify(doc)],
  );
  const [run] = rows;
  if (run.announced) {
    throw new Error(
      "Announcing is on for the nouzot source, so every new resource would be posted to the feed. Turn it off first: update sources.sources set config = config || '{\"announce\": false}' where source_key = 'nouzot';",
    );
  }
  if (run.failed.length) {
    const lines = run.failed.map((f) => `  ${f.list}[${f.index}] ${f.external_id}: ${f.reason}`);
    throw new Error(`The database refused these rows:\n${lines.join('\n')}`);
  }
  await client.query('commit');
  const counts = await client.query(
    `select coalesce(l.code, 'no language') as language, count(*)::integer as n
     from library.resources r
     left join library.languages l on l.code = any (r.languages)
     group by l.code, l.sort order by l.sort`,
  );
  console.log(`Loaded ${run.resources} resources and ${run.organizations} organizations.`);
  for (const c of counts.rows) console.log(`  ${c.language}: ${c.n}`);
}

async function main() {
  const opts = parseImportArgs(process.argv.slice(2));
  if (opts.error) throw new Error(opts.error);
  const doc = JSON.parse(readFileSync(path.resolve(root, opts.file), 'utf8'));
  const problems = exportProblems(doc);
  if (problems.length) throw new Error(problems.join('\n'));

  const envFile = loadEnvFile(root, opts.env);
  if (envFile) console.log(`Read ${envFile}.`);
  const names = envNames(opts.env);
  const ref = process.env[names.ref];
  const url = process.env[names.dbUrl];
  const wrong = checkTarget(opts.env, ref, url);
  if (wrong.length) throw new Error(wrong.join('\n'));
  if (opts.env === 'prod' && !(await confirmProd(ref, opts.confirm))) {
    throw new Error(
      'Stopped: prod needs the prod project ref, typed at the prompt or given with --confirm.',
    );
  }
  console.log(`Target: ${opts.env}${ref ? ` (${ref})` : ''} ${redact(url)}`);

  const client = new pg.Client(pgConfig(url));
  client.on('error', () => {});
  await client.connect();
  try {
    await load(client, doc);
  } finally {
    // Ending the session rolls back an import that was not committed.
    await client.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error(redact(`Nothing was loaded. ${err?.code ? pgErrorText(err) : err.message}`));
  process.exit(1);
});
