import { assertEquals } from '@std/assert';
import type { RpcCall } from '../_shared/db.ts';
import { makeLogger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import { makeAdapter, type RemoveFiles } from './adapter.ts';
import {
  type CleanupAdapter,
  type CleanupStats,
  filesOf,
  handle,
  type Orphan,
  parse,
  spec,
  type Upload,
} from './handler.ts';

const orphan = (id: string, bucket: Orphan['bucket'] = 'media'): Orphan => ({
  media_id: id,
  bucket,
  path: `acct/${id}`,
});

const NONE = {
  unregistered_found: 0,
  unregistered_removed: 0,
  unrecognised: 0,
};
const upload = (bucket: Upload['bucket'], n: number): Upload => ({
  bucket,
  name: `acct/u${n}/full.jpg`,
});

interface Fake extends CleanupAdapter {
  removed: Array<[string, string[]]>;
  forgotten: string[][];
  finished: Array<[string, CleanupStats, string | undefined]>;
}

function fake(opts: {
  orphans?: Result<Orphan[]>;
  unregistered?: Result<Upload[]>;
  unrecognised?: Result<number>;
  remove?: (bucket: string, files: string[]) => Result<null>;
  forget?: Result<number>;
}): Fake {
  const f: Fake = {
    removed: [],
    forgotten: [],
    finished: [],
    startRun: () => Promise.resolve(ok(3)),
    orphans: () => Promise.resolve(opts.orphans ?? ok([])),
    unregistered: () => Promise.resolve(opts.unregistered ?? ok([])),
    unrecognised: () => Promise.resolve(opts.unrecognised ?? ok(0)),
    removeFiles: (bucket, files) => {
      f.removed.push([bucket, files]);
      return Promise.resolve(opts.remove ? opts.remove(bucket, files) : ok(null));
    },
    forget: (ids) => {
      f.forgotten.push(ids);
      return Promise.resolve(opts.forget ?? ok(ids.length));
    },
    finishRun: (_runId, status, stats, error) => {
      f.finished.push([status, { ...stats }, error]);
      return Promise.resolve(ok(null));
    },
  };
  return f;
}

Deno.test('the spec runs from cron or the server only', () => {
  assertEquals(spec.name, 'media-cleanup');
  assertEquals(spec.callers, ['cron', 'service']);
  assertEquals(parse(null), ok({}));
  assertEquals(parse({}), ok({}));
  assertEquals(parse([1]), err('invalid'));
});

Deno.test('a photo has up to three files, older ones a full.jpg; claim proof has one', () => {
  assertEquals(filesOf(orphan('m1')), [
    'acct/m1/thumb.jpg',
    'acct/m1/feed.jpg',
    'acct/m1/full.jpg',
  ]);
  assertEquals(filesOf(orphan('c1', 'claims')), ['acct/c1/full.jpg']);
  assertEquals(filesOf(orphan('p1', 'posts')), [
    'acct/p1/thumb.jpg',
    'acct/p1/feed.jpg',
    'acct/p1/full.jpg',
  ]);
  assertEquals(filesOf(orphan('f1', 'feedback')), ['acct/f1/full.jpg']);
});

Deno.test('a run deletes the files of every orphan, then forgets them', async () => {
  const f = fake({
    orphans: ok([
      orphan('m1'),
      orphan('c1', 'claims'),
      orphan('f1', 'feedback'),
      orphan('m2'),
      orphan('p1', 'posts'),
    ]),
  });
  assertEquals(await handle({}, f), ok({ found: 5, removed: 5, failed: 0, ...NONE }));
  assertEquals(
    f.removed.map(([bucket, files]) => [bucket, files.length]),
    [
      ['media', 6],
      ['claims', 1],
      ['posts', 3],
      ['feedback', 1],
    ],
  );
  assertEquals(f.forgotten, [['m1', 'm2', 'c1', 'p1', 'f1']]);
  assertEquals(f.finished, [['ok', { found: 5, removed: 5, failed: 0, ...NONE }, undefined]]);
});

Deno.test('nothing to do is a quiet run', async () => {
  const f = fake({});
  assertEquals(await handle({}, f), ok({ found: 0, removed: 0, failed: 0, ...NONE }));
  assertEquals(f.removed, []);
  assertEquals(f.forgotten, []);
  assertEquals(f.finished[0]?.[0], 'ok');
});

Deno.test('records stay when their files could not be deleted', async () => {
  const f = fake({
    orphans: ok([orphan('m1'), orphan('c1', 'claims')]),
    remove: (bucket) => (bucket === 'media' ? err('storage') : ok(null)),
  });
  assertEquals(await handle({}, f), ok({ found: 2, removed: 1, failed: 1, ...NONE }));
  assertEquals(f.forgotten, [['c1']]);
  assertEquals(f.finished[0]?.[0], 'failed');
});

Deno.test('a failed listing ends the run as failed', async () => {
  const f = fake({ orphans: err('timeout') });
  assertEquals(await handle({}, f), err('timeout'));
  assertEquals(f.finished, [
    [
      'failed',
      {
        found: 0,
        removed: 0,
        failed: 0,
        ...NONE,
      },
      'orphans:timeout',
    ],
  ]);
});

Deno.test('a failed forget ends the run as failed', async () => {
  const f = fake({ orphans: ok([orphan('m1')]), forget: err('unknown') });
  assertEquals(await handle({}, f), err('unknown'));
  assertEquals(f.finished[0]?.[2], 'forget:unknown');
});

Deno.test('uploads that were never registered are removed by name, per bucket', async () => {
  const f = fake({
    unregistered: ok([
      upload('media', 1),
      upload('feedback', 4),
      upload('claims', 2),
      upload('posts', 3),
    ]),
    unrecognised: ok(2),
  });
  assertEquals(
    await handle({}, f),
    ok({
      found: 0,
      removed: 0,
      failed: 0,
      unregistered_found: 4,
      unregistered_removed: 4,
      unrecognised: 2,
    }),
  );
  assertEquals(f.removed, [
    ['media', ['acct/u1/full.jpg']],
    ['claims', ['acct/u2/full.jpg']],
    ['posts', ['acct/u3/full.jpg']],
    ['feedback', ['acct/u4/full.jpg']],
  ]);
  assertEquals(f.forgotten, []);
  assertEquals(f.finished[0]?.[0], 'ok');
});

Deno.test('a long list is removed in batches of 100', async () => {
  const many = Array.from({ length: 250 }, (_, n) => upload('media', n));
  const f = fake({ unregistered: ok(many) });
  const done = await handle({}, f);
  assertEquals(done.ok && done.value.unregistered_removed, 250);
  assertEquals(
    f.removed.map(([, files]) => files.length),
    [100, 100, 50],
  );
});

Deno.test('a failed removal is counted, fails the run, and is listed again next run', async () => {
  const f = fake({
    unregistered: ok([upload('media', 1), upload('claims', 2)]),
    remove: (bucket) => (bucket === 'media' ? err('storage') : ok(null)),
  });
  assertEquals(
    await handle({}, f),
    ok({
      found: 0,
      removed: 0,
      failed: 1,
      unregistered_found: 2,
      unregistered_removed: 1,
      unrecognised: 0,
    }),
  );
  assertEquals(f.finished[0]?.[0], 'failed');
});

Deno.test('a failed unregistered listing ends the run as failed', async () => {
  const f = fake({ unregistered: err('timeout') });
  assertEquals(await handle({}, f), err('timeout'));
  assertEquals(f.finished[0]?.[2], 'unregistered:timeout');
  const g = fake({ unrecognised: err('timeout') });
  assertEquals(await handle({}, g), err('timeout'));
  assertEquals(g.finished[0]?.[2], 'unrecognised:timeout');
});

Deno.test(
  'orphans are removed in chunks under the Storage cap, and a failed chunk fails only its own',
  async () => {
    const orphans = Array.from({ length: 350 }, (_, i) => orphan(`m${i}`, 'posts'));
    const f = fake({
      orphans: ok(orphans),
      remove: (_bucket, files) => (files[0] === 'acct/m100/thumb.jpg' ? err('storage') : ok(null)),
    });
    const out = await handle({}, f);
    assertEquals(f.removed.length, 4);
    assertEquals(
      f.removed.every(([, files]) => files.length <= 300),
      true,
    );
    assertEquals(f.removed.flatMap(([, files]) => files).length, 350 * 3);
    assertEquals(f.forgotten.flat().length, 250);
    assertEquals(f.forgotten.flat().includes('m100'), false);
    assertEquals(f.forgotten.flat().includes('m349'), true);
    assertEquals(out.ok && [out.value.found, out.value.removed, out.value.failed], [350, 250, 100]);
    assertEquals(f.finished[0]?.[0], 'failed');
  },
);

Deno.test('the adapter calls the media RPCs and Storage', async () => {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const replies: Record<string, unknown> = {
    job_start: 3,
    media_orphans: null,
    media_forget: 2,
    media_unregistered_uploads: [{ bucket: 'posts', name: 'a/b/full.jpg' }],
    media_unrecognised_uploads: 4,
    job_finish: null,
  };
  const call: RpcCall = (fn, args) => {
    calls.push([fn, args]);
    return Promise.resolve({ data: replies[fn], error: null });
  };
  const removals: Array<[string, string[]]> = [];
  let failNext = false;
  const remove: RemoveFiles = (bucket, files) => {
    removals.push([bucket, files]);
    return Promise.resolve({ error: failNext ? { message: 'denied' } : null });
  };
  const lines: string[] = [];
  const a = makeAdapter(
    call,
    remove,
    makeLogger('media-cleanup', (l) => lines.push(l)),
  );

  assertEquals(await a.startRun(), ok(3));
  assertEquals(await a.orphans(), ok([]));
  assertEquals(await a.removeFiles('media', ['acct/m1/full.jpg']), ok(null));
  failNext = true;
  assertEquals(await a.removeFiles('claims', ['acct/c1/full.jpg']), err('storage'));
  assertEquals(await a.forget(['m1', 'm2']), ok(2));
  assertEquals(await a.unregistered(), ok([{ bucket: 'posts', name: 'a/b/full.jpg' }]));
  assertEquals(await a.unrecognised(), ok(4));
  assertEquals(await a.finishRun(3, 'ok', { found: 0, removed: 0, failed: 0, ...NONE }), ok(null));

  assertEquals(
    calls.map(([fn]) => fn),
    [
      'job_start',
      'media_orphans',
      'media_forget',
      'media_unregistered_uploads',
      'media_unrecognised_uploads',
      'job_finish',
    ],
  );
  assertEquals(calls[0]?.[1], { job: 'media-cleanup' });
  assertEquals(calls[1]?.[1], { n: 500 });
  assertEquals(calls[3]?.[1], { n: 500 });
  assertEquals(calls[2]?.[1], { ids: ['m1', 'm2'] });
  assertEquals(removals, [
    ['media', ['acct/m1/full.jpg']],
    ['claims', ['acct/c1/full.jpg']],
  ]);
  const warned = JSON.parse(lines[0] ?? '{}');
  assertEquals([warned.event, warned.bucket, warned.count], ['media_remove_failed', 'claims', 1]);
});
