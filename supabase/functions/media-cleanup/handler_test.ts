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
} from './handler.ts';

const orphan = (id: string, bucket: Orphan['bucket'] = 'media'): Orphan => ({
  media_id: id,
  bucket,
  path: `acct/${id}`,
});

interface Fake extends CleanupAdapter {
  removed: Array<[string, string[]]>;
  forgotten: string[][];
  finished: Array<[string, CleanupStats, string | undefined]>;
}

function fake(opts: {
  orphans?: Result<Orphan[]>;
  remove?: (bucket: string) => Result<null>;
  forget?: Result<number>;
}): Fake {
  const f: Fake = {
    removed: [],
    forgotten: [],
    finished: [],
    startRun: () => Promise.resolve(ok(3)),
    orphans: () => Promise.resolve(opts.orphans ?? ok([])),
    removeFiles: (bucket, files) => {
      f.removed.push([bucket, files]);
      return Promise.resolve(opts.remove ? opts.remove(bucket) : ok(null));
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

Deno.test('a photo has three sizes; claim proof has one', () => {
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
});

Deno.test('a run deletes the files of every orphan, then forgets them', async () => {
  const f = fake({
    orphans: ok([orphan('m1'), orphan('c1', 'claims'), orphan('m2'), orphan('p1', 'posts')]),
  });
  assertEquals(await handle({}, f), ok({ found: 4, removed: 4, failed: 0 }));
  assertEquals(
    f.removed.map(([bucket, files]) => [bucket, files.length]),
    [
      ['media', 6],
      ['claims', 1],
      ['posts', 3],
    ],
  );
  assertEquals(f.forgotten, [['m1', 'm2', 'c1', 'p1']]);
  assertEquals(f.finished, [['ok', { found: 4, removed: 4, failed: 0 }, undefined]]);
});

Deno.test('nothing to do is a quiet run', async () => {
  const f = fake({});
  assertEquals(await handle({}, f), ok({ found: 0, removed: 0, failed: 0 }));
  assertEquals(f.removed, []);
  assertEquals(f.forgotten, []);
  assertEquals(f.finished[0]?.[0], 'ok');
});

Deno.test('records stay when their files could not be deleted', async () => {
  const f = fake({
    orphans: ok([orphan('m1'), orphan('c1', 'claims')]),
    remove: (bucket) => (bucket === 'media' ? err('storage') : ok(null)),
  });
  assertEquals(await handle({}, f), ok({ found: 2, removed: 1, failed: 1 }));
  assertEquals(f.forgotten, [['c1']]);
  assertEquals(f.finished[0]?.[0], 'failed');
});

Deno.test('a failed listing ends the run as failed', async () => {
  const f = fake({ orphans: err('timeout') });
  assertEquals(await handle({}, f), err('timeout'));
  assertEquals(f.finished, [['failed', { found: 0, removed: 0, failed: 0 }, 'orphans:timeout']]);
});

Deno.test('a failed forget ends the run as failed', async () => {
  const f = fake({ orphans: ok([orphan('m1')]), forget: err('unknown') });
  assertEquals(await handle({}, f), err('unknown'));
  assertEquals(f.finished[0]?.[2], 'forget:unknown');
});

Deno.test('the adapter calls the media RPCs and Storage', async () => {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const replies: Record<string, unknown> = {
    job_start: 3,
    media_orphans: null,
    media_forget: 2,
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
  assertEquals(await a.finishRun(3, 'ok', { found: 0, removed: 0, failed: 0 }), ok(null));

  assertEquals(
    calls.map(([fn]) => fn),
    ['job_start', 'media_orphans', 'media_forget', 'job_finish'],
  );
  assertEquals(calls[0]?.[1], { job: 'media-cleanup' });
  assertEquals(calls[2]?.[1], { ids: ['m1', 'm2'] });
  assertEquals(removals, [
    ['media', ['acct/m1/full.jpg']],
    ['claims', ['acct/c1/full.jpg']],
  ]);
  const warned = JSON.parse(lines[0] ?? '{}');
  assertEquals([warned.event, warned.bucket, warned.count], ['media_remove_failed', 'claims', 1]);
});
