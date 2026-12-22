#!/usr/bin/env node
// Fetch the api types CI generated for a branch and write them to
// packages/kernel/src/database.types.ts. The Supabase CLI isn't available in
// agent sessions, and hand-editing the file cost time and was checked only by
// eye. The CI `db` job uploads the file as the `database-types` artifact,
// even when the drift check fails.
//   npm run types:pull               # this branch's newest CI run
//   npm run types:pull -- <branch>
// Needs `gh` signed in and `unzip`. Uses only `gh api` (REST).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const TYPES_FILE = 'packages/kernel/src/database.types.ts';
export const ARTIFACT = 'database-types';

/** owner/repo from a git remote URL (https or ssh). */
export function repoFromRemote(url) {
  const m = /github\.com[:/]([^/]+)\/([^/]+?)(\.git)?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** The newest artifact with our name from a list of runs' artifacts. */
export function pickArtifact(artifacts) {
  return (
    artifacts
      .filter((a) => a.name === ARTIFACT && !a.expired)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0] ?? null
  );
}

function main() {
  const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
  const branch = process.argv[2] || sh('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
  const repo = repoFromRemote(sh('git', ['remote', 'get-url', 'origin']));
  if (!repo) throw new Error('origin is not a GitHub remote');
  const gh = (path) => JSON.parse(sh('gh', ['api', path]));

  const runs = gh(
    `repos/${repo}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=10`,
  ).workflow_runs.filter((r) => r.name === 'CI');
  const head = sh('git', ['rev-parse', 'HEAD']);
  const artifacts = [];
  for (const run of runs) {
    for (const a of gh(`repos/${repo}/actions/runs/${run.id}/artifacts`).artifacts) {
      artifacts.push({ ...a, head_sha: run.head_sha });
    }
  }
  const picked = pickArtifact(artifacts);
  if (!picked) {
    console.error(`No ${ARTIFACT} artifact on ${branch} yet. Push, wait for the CI db job, retry.`);
    process.exit(1);
  }
  if (picked.head_sha !== head) {
    console.warn(
      `Note: the newest artifact is from ${picked.head_sha.slice(0, 7)}, not HEAD ` +
        `${head.slice(0, 7)}. Push your migration change first if it is newer.`,
    );
  }
  const dir = mkdtempSync(join(tmpdir(), 'kv-types-'));
  const zip = join(dir, 'types.zip');
  writeFileSync(
    zip,
    execFileSync('gh', ['api', `repos/${repo}/actions/artifacts/${picked.id}/zip`]),
  );
  execFileSync('unzip', ['-q', '-o', zip, '-d', dir]);
  const file = join(dir, 'database.types.ts');
  if (!existsSync(file)) throw new Error('the artifact has no database.types.ts');
  const next = readFileSync(file, 'utf8');
  const before = readFileSync(TYPES_FILE, 'utf8');
  writeFileSync(TYPES_FILE, next);
  console.log(
    before === next
      ? `${TYPES_FILE} already matches CI.`
      : `Wrote ${TYPES_FILE} from CI run artifact ${picked.id}. Commit it.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
