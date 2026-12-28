import { assertEquals } from '@std/assert';
import { err, ok, type Result } from '../_shared/result.ts';
import {
  type BackupAdapter,
  type BackupStats,
  BATCH,
  type Batch,
  BUDGET_MS,
  handle,
  parse,
  type PhotoFile,
  spec,
  type State,
} from './handler.ts';

const file = (n: number): PhotoFile => ({ bucket: 'posts', name: `acct/m${n}/feed.jpg` });
const files = (n: number) => Array.from({ length: n }, (_, i) => file(i));
const STATS: BackupStats = {
  off: false,
  copied: 0,
  removed: 0,
  failed: 0,
  overdue: 0,
  missing: 0,
};

interface Fake extends BackupAdapter {
  steps: string[];
  finished: Array<[string, BackupStats, string | undefined]>;
}

interface Opts {
  on?: boolean;
  open?: Result<null>;
  claim?: Result<PhotoFile[]>;
  expired?: Result<PhotoFile[]>;
  missing?: Result<PhotoFile[]>;
  state?: Result<State>;
  act?: (batch: PhotoFile[]) => Batch;
  note?: Result<number>;
  /** Milliseconds each batch takes. */
  takes?: number;
}

function fake(o: Opts = {}): Fake {
  let clock = 1_000;
  const steps: string[] = [];
  const act = (name: string) => (batch: PhotoFile[]) => {
    steps.push(`${name} ${batch.length}`);
    clock += o.takes ?? 0;
    return Promise.resolve(o.act ? o.act(batch) : { done: batch, code: null });
  };
  const note = (name: string) => (done: PhotoFile[]) => {
    steps.push(`${name} ${done.length}`);
    return Promise.resolve(o.note ?? ok(done.length));
  };
  const f: Fake = {
    steps,
    finished: [],
    on: o.on ?? true,
    now: () => clock,
    startRun: () => {
      steps.push('start');
      return Promise.resolve(ok(3));
    },
    open: () => {
      steps.push('open');
      return Promise.resolve(o.open ?? ok(null));
    },
    claim: () => Promise.resolve(o.claim ?? ok([])),
    copy: act('copy'),
    markCopied: note('copied'),
    expired: () => Promise.resolve(o.expired ?? ok([])),
    remove: act('remove'),
    forget: note('forget'),
    state: () => Promise.resolve(o.state ?? ok({ overdue: 0, missing: 0 })),
    missing: () => Promise.resolve(o.missing ?? ok([])),
    restore: act('restore'),
    finishRun: (_id, status, stats, error) => {
      f.finished.push([status, { ...stats }, error]);
      return Promise.resolve(ok(null));
    },
  };
  return f;
}

Deno.test('the spec runs from cron or the server only', () => {
  assertEquals(spec.name, 'photo-backup');
  assertEquals(spec.callers, ['cron', 'service']);
  assertEquals(parse(null), ok({ restore: false }));
  assertEquals(parse({}), ok({ restore: false }));
  assertEquals(parse({ restore: true }), ok({ restore: true }));
  assertEquals(parse({ restore: 'yes' }), err('invalid'));
  assertEquals(parse([1]), err('invalid'));
});

Deno.test('without its secrets a run is quiet and touches nothing', async () => {
  const f = fake({ on: false, claim: ok(files(3)) });
  assertEquals(await handle({ restore: false }, f), ok({ ...STATS, off: true }));
  assertEquals(f.steps, ['start']);
  assertEquals(f.finished, [['ok', { ...STATS, off: true }, undefined]]);
});

Deno.test('a run deletes old copies, then copies new photos, noting each batch', async () => {
  const f = fake({ expired: ok(files(2)), claim: ok(files(BATCH + 5)) });
  const stats = { ...STATS, copied: BATCH + 5, removed: 2 };
  assertEquals(await handle({ restore: false }, f), ok(stats));
  assertEquals(f.steps, [
    'start',
    'open',
    'remove 2',
    'forget 2',
    `copy ${BATCH}`,
    `copied ${BATCH}`,
    'copy 5',
    'copied 5',
  ]);
  assertEquals(f.finished, [['ok', stats, undefined]]);
});

Deno.test('one unreadable photo does not stop the others, and fails the run', async () => {
  const f = fake({
    claim: ok(files(BATCH + 1)),
    act: (batch) =>
      batch.length === BATCH
        ? { done: batch.slice(1), code: 'storage' }
        : { done: batch, code: null },
  });
  const stats = { ...STATS, copied: BATCH, failed: 1 };
  assertEquals(await handle({ restore: false }, f), ok(stats));
  assertEquals(f.finished, [['failed', stats, 'copy:storage']]);
});

Deno.test('a full bucket, a refused key or an outage stops the copying', async () => {
  for (const code of ['cap_exceeded', 'provider_config', 'provider_unavailable', 'timeout']) {
    const f = fake({ claim: ok(files(3 * BATCH)), act: () => ({ done: [file(0)], code }) });
    const stats = { ...STATS, copied: 1, failed: BATCH - 1 };
    assertEquals(await handle({ restore: false }, f), ok(stats));
    assertEquals(f.finished, [['failed', stats, `copy:${code}`]]);
  }
});

Deno.test('copies that could not be noted count as not made', async () => {
  const f = fake({ claim: ok(files(2 * BATCH)), note: err('timeout') });
  const stats = { ...STATS, failed: BATCH };
  assertEquals(await handle({ restore: false }, f), ok(stats));
  assertEquals(f.finished, [['failed', stats, 'copy:timeout']]);
});

Deno.test('a long list ends when the time is up; the next run goes on', async () => {
  const f = fake({ claim: ok(files(10 * BATCH)), takes: BUDGET_MS / 2 });
  assertEquals(await handle({ restore: false }, f), ok({ ...STATS, copied: 2 * BATCH }));
  assertEquals(f.finished[0]?.[0], 'ok');
});

Deno.test('a photo that waits too long, or is gone from Storage, fails the run', async () => {
  const f = fake({ state: ok({ overdue: 4, missing: 1 }) });
  const stats = { ...STATS, overdue: 4, missing: 1 };
  assertEquals(await handle({ restore: false }, f), ok(stats));
  assertEquals(f.finished, [['failed', stats, 'overdue,missing']]);
});

Deno.test('a step that fails outright ends the run with its name', async () => {
  const cases: Array<[Opts, string]> = [
    [{ open: err('provider_config') }, 'open:provider_config'],
    [{ expired: err('timeout') }, 'expired:timeout'],
    [{ claim: err('timeout') }, 'claim:timeout'],
    [{ state: err('timeout') }, 'state:timeout'],
  ];
  for (const [opts, error] of cases) {
    const f = fake(opts);
    assertEquals(await handle({ restore: false }, f), err(error.split(':')[1] ?? ''));
    assertEquals(f.finished, [['failed', STATS, error]]);
  }
});

Deno.test('a restore puts missing photos back and records no run', async () => {
  const f = fake({
    missing: ok(files(BATCH + 2)),
    act: (batch) =>
      batch.length === 2 ? { done: [file(0)], code: 'copy_damaged' } : { done: batch, code: null },
  });
  assertEquals(
    await handle({ restore: true }, f),
    ok({ found: BATCH + 2, restored: BATCH + 1, failed: 1 }),
  );
  assertEquals(f.steps, ['open', `restore ${BATCH}`, 'restore 2']);
  assertEquals(f.finished, []);
});

Deno.test('a restore without the secrets says so', async () => {
  assertEquals(await handle({ restore: true }, fake({ on: false })), err('not_configured'));
  const f = fake({ open: err('provider_config') });
  assertEquals(await handle({ restore: true }, f), err('provider_config'));
  assertEquals(await handle({ restore: true }, fake({ missing: err('timeout') })), err('timeout'));
});
