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
  stale: 0,
  missing: 0,
  lost: 0,
};
const STATE: State = { copies: 0, overdue: 0, stale: 0, missing: 0, lost: 0, unchecked: 0 };

interface Fake extends BackupAdapter {
  steps: string[];
  finished: Array<[string, BackupStats, string | undefined]>;
}

interface Opts {
  on?: boolean;
  open?: Result<null>;
  claim?: Result<PhotoFile[]>;
  expired?: Result<PhotoFile[]>;
  unchecked?: Result<PhotoFile[]>;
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
    state: () => Promise.resolve(o.state ?? ok(STATE)),
    unchecked: () => Promise.resolve(o.unchecked ?? ok([])),
    restore: act('restore'),
    markChecked: note('checked'),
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

Deno.test('once there are copies, a backup without its secrets is a failure', async () => {
  const f = fake({ on: false, state: ok({ ...STATE, copies: 2 }) });
  assertEquals(await handle({ restore: false }, f), err('not_configured'));
  assertEquals(f.finished, [['failed', { ...STATS, off: true }, 'open:not_configured']]);
});

Deno.test('deletes take half the time at most, so copies are made every day', async () => {
  const f = fake({
    expired: ok(files(10 * BATCH)),
    claim: ok(files(10 * BATCH)),
    takes: BUDGET_MS / 4,
  });
  assertEquals(
    await handle({ restore: false }, f),
    ok({ ...STATS, removed: 2 * BATCH, copied: 2 * BATCH }),
  );
});

Deno.test('one bad photo does not stop the others, and fails the run', async () => {
  for (const code of ['storage', 'timeout', 'provider_unavailable']) {
    const f = fake({
      claim: ok(files(BATCH + 1)),
      act: (batch) =>
        batch.length === BATCH ? { done: batch.slice(1), code } : { done: batch, code: null },
    });
    const stats = { ...STATS, copied: BATCH, failed: 1 };
    assertEquals(await handle({ restore: false }, f), ok(stats));
    assertEquals(f.finished, [['failed', stats, `copy:${code}`]]);
  }
});

Deno.test('a full bucket, a refused key or an outage stops the copying', async () => {
  const cases: Array<[string, PhotoFile[]]> = [
    ['cap_exceeded', [file(0)]],
    ['provider_config', [file(0)]],
    ['timeout', []],
  ];
  for (const [code, done] of cases) {
    const f = fake({ claim: ok(files(3 * BATCH)), act: () => ({ done, code }) });
    const stats = { ...STATS, copied: done.length, failed: BATCH - done.length };
    assertEquals(await handle({ restore: false }, f), ok(stats));
    assertEquals(f.finished, [['failed', stats, `copy:${code}`]]);
  }
});

Deno.test('any number of gone files never hides the good ones behind them', async () => {
  const act = (code: string) => (batch: PhotoFile[]) =>
    batch[0]?.name === file(0).name ? { done: [], code } : { done: batch, code: null };
  const f = fake({ claim: ok(files(3 * BATCH)), act: act('photo_gone') });
  const stats = { ...STATS, copied: 2 * BATCH, failed: BATCH };
  assertEquals(await handle({ restore: false }, f), ok(stats));
  assertEquals(f.finished, [['failed', stats, 'copy:photo_gone']]);
  // What came after them is the news.
  const full = fake({
    claim: ok(files(3 * BATCH)),
    act: (batch) => ({
      done: [],
      code: batch[0]?.name === file(0).name ? 'photo_gone' : 'cap_exceeded',
    }),
  });
  await handle({ restore: false }, full);
  assertEquals(full.finished[0]?.[2], 'copy:cap_exceeded');
  for (const code of ['http_404', 'copy_damaged']) {
    const back = fake({ unchecked: ok(files(3 * BATCH)), act: act(code) });
    assertEquals(
      await handle({ restore: true }, back),
      ok({ checked: 2 * BATCH, restored: 0, failed: BATCH, left: 0 }),
    );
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

Deno.test('anything late, missing or lost fails the run', async () => {
  for (const what of ['overdue', 'stale', 'missing', 'lost'] as const) {
    const f = fake({ state: ok({ ...STATE, copies: 9, unchecked: 9, [what]: 4 }) });
    const stats = { ...STATS, [what]: 4 };
    assertEquals(await handle({ restore: false }, f), ok(stats));
    assertEquals(f.finished, [['failed', stats, what]]);
  }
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

Deno.test('a restore looks at every photo, says what it put back, and what is left', async () => {
  const f = fake({
    unchecked: ok(files(BATCH + 2)),
    state: ok({ ...STATE, copies: 50, unchecked: 7 }),
    act: (batch) =>
      batch.length === 2
        ? { done: [file(0)], code: 'copy_damaged', restored: 1 }
        : { done: batch, code: null, restored: 3 },
  });
  assertEquals(
    await handle({ restore: true }, f),
    ok({ checked: BATCH + 1, restored: 4, failed: 1, left: 7 }),
  );
  assertEquals(f.steps, ['open', `restore ${BATCH}`, `checked ${BATCH}`, 'restore 2', 'checked 1']);
  assertEquals(f.finished, []);
});

Deno.test('a restore that cannot start says why', async () => {
  assertEquals(await handle({ restore: true }, fake({ on: false })), err('not_configured'));
  const cases: Array<[Opts, string]> = [
    [{ open: err('provider_config') }, 'provider_config'],
    [{ unchecked: err('timeout') }, 'timeout'],
    [{ state: err('timeout') }, 'timeout'],
  ];
  for (const [opts, code] of cases) {
    assertEquals(await handle({ restore: true }, fake(opts)), err(code));
  }
});
