// K106: every pg_cron job the migrations schedule has an ops.expectations row, every
// expectation's runbook page exists, and the runbook has the pages the issue asks for.
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const migrationsDir = path.join(root, 'supabase', 'migrations');
const migrations = fs
  .readdirSync(migrationsDir)
  .sort()
  .map((f) => fs.readFileSync(path.join(migrationsDir, f), 'utf8'));

function scheduledJobs() {
  const jobs = new Set();
  for (const sql of migrations) {
    for (const m of sql.matchAll(/cron\.schedule\(\s*'(kv-[a-z0-9-]+)'/g)) jobs.add(m[1]);
  }
  return [...jobs].sort();
}

/** The value lists of every `insert into ops.expectations`. */
function expectationInserts() {
  return migrations
    .flatMap((sql) => [...sql.matchAll(/insert into ops\.expectations[\s\S]*?;/g)])
    .map((m) => m[0]);
}

test('every scheduled cron job has an expectation row', () => {
  const inserts = expectationInserts().join('\n');
  const jobs = scheduledJobs();
  expect(jobs.length).toBeGreaterThanOrEqual(11);
  expect(jobs.filter((j) => !inserts.includes(`'${j}'`))).toEqual([]);
});

test('every expectation names a runbook page that exists', () => {
  const pages = expectationInserts().flatMap((sql) => [
    ...sql.matchAll(/'(docs\/runbook\/[a-z0-9-]+\.md)'/g),
  ]);
  expect(pages.length).toBeGreaterThanOrEqual(5);
  expect(pages.map((m) => m[1]).filter((p) => !fs.existsSync(path.join(root, p)))).toEqual([]);
});

test('the runbook has a page per alert and the five task pages, all linked from its index', () => {
  const dir = path.join(root, 'docs', 'runbook');
  const index = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  const pages = [
    'outbox-lag.md',
    'job-failure.md',
    'sync-failure.md',
    'purge-failure.md',
    'moderation-queue.md',
    'feedback.md',
    'robot-check.md',
    'alerts.md',
    'moderation-duty.md',
    'restore-hidden-content.md',
    'rotate-secrets.md',
    'rerun-import.md',
    'pause-sign-ups.md',
    'weekly-report.md',
  ];
  expect(pages.filter((p) => !fs.existsSync(path.join(dir, p)))).toEqual([]);
  expect(pages.filter((p) => !index.includes(`(${p})`))).toEqual([]);
});

test('each alert page says what it means, what to check first, and how to fix it', () => {
  const dir = path.join(root, 'docs', 'runbook');
  for (const page of [
    'outbox-lag.md',
    'job-failure.md',
    'sync-failure.md',
    'purge-failure.md',
    'moderation-queue.md',
    'feedback.md',
    'robot-check.md',
    'alerts.md',
  ]) {
    const text = fs.readFileSync(path.join(dir, page), 'utf8');
    for (const heading of ['## What it means', '## First checks', '## Fix']) {
      expect([page, text.includes(heading)]).toEqual([page, true]);
    }
  }
});
