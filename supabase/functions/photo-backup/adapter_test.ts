// The adapter against a stand-in for Backblaze B2 that keeps files, checks tokens and
// SHA-1, and answers as backblaze.com/apidocs says.

import { assertEquals } from '@std/assert';
import type { RpcCall } from '../_shared/db.ts';
import { makeLogger } from '../_shared/log.ts';
import { err, ok } from '../_shared/result.ts';
import {
  AUTHORIZE,
  b2Code,
  copyName,
  FAILS,
  type Files,
  isGone,
  LANES,
  makeAdapter,
  sha1,
} from './adapter.ts';
import type { PhotoFile } from './handler.ts';

const photo = (n: number): PhotoFile => ({ bucket: 'posts', name: `acct/m${n}/feed.jpg` });
const bytesOf = (text: string) => new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;

interface Version {
  fileId: string;
  fileName: string;
  body: Uint8Array<ArrayBuffer>;
}

function b2(opts: { type?: string; buckets?: unknown } = {}) {
  const state = {
    versions: [] as Version[],
    calls: [] as string[],
    /** Answers to give instead, by step, first in first out. */
    refuse: {} as Record<string, Array<[number, string]>>,
    encrypted: true,
    atOnce: 0,
    most: 0,
  };
  let ids = 0;
  const answer = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fail = (status: number, code: string) => answer(status, { status, code, message: 'no' });
  const serve = async (url: string, init: RequestInit): Promise<Response> => {
    const step = url.startsWith('https://pod')
      ? 'b2_upload_file'
      : url.startsWith('https://f1.test/file/')
        ? 'download'
        : url.split('/').at(-1)!;
    state.calls.push(step);
    const headers = new Headers(init.headers);
    const refused = state.refuse[step]?.shift();
    if (refused) return fail(...refused);
    if (step === 'b2_authorize_account') {
      assertEquals(url, AUTHORIZE);
      if (headers.get('authorization') !== `Basic ${btoa('id:key')}`) {
        return fail(401, 'unauthorized');
      }
      return answer(200, {
        accountId: 'a1',
        authorizationToken: 'token',
        apiInfo: {
          storageApi: {
            apiUrl: 'https://api1.test',
            downloadUrl: 'https://f1.test',
            allowed: { buckets: opts.buckets ?? [{ id: 'b1', name: 'nouzot photos' }] },
          },
        },
      });
    }
    if (step === 'b2_upload_file') {
      if (headers.get('authorization') !== url) return fail(401, 'bad_auth_token');
      state.encrypted &&= headers.get('x-bz-server-side-encryption') === 'AES256';
      const body = init.body as Uint8Array<ArrayBuffer>;
      if (headers.get('x-bz-content-sha1') !== (await sha1(body))) return fail(400, 'bad_request');
      const fileName = decodeURIComponent(headers.get('x-bz-file-name') ?? '');
      state.versions.push({ fileId: `v${++ids}`, fileName, body });
      return answer(200, {});
    }
    if (headers.get('authorization') !== 'token') return fail(401, 'bad_auth_token');
    if (step === 'download') {
      const name = decodeURIComponent(url.replace('https://f1.test/file/nouzot%20photos/', ''));
      const found = state.versions.findLast((v) => v.fileName === name);
      if (!found) return fail(404, 'not_found');
      return new Response(found.body, {
        headers: { 'x-bz-content-sha1': await sha1(bytesOf(new TextDecoder().decode(found.body))) },
      });
    }
    const body = JSON.parse(String(init.body)) as Record<string, string>;
    if (step === 'b2_list_buckets') {
      return body.bucketId === 'b1' && body.accountId === 'a1'
        ? answer(200, { buckets: [{ bucketType: opts.type ?? 'allPrivate' }] })
        : fail(401, 'unauthorized');
    }
    if (step === 'b2_get_upload_url') {
      const uploadUrl = `https://pod.test/${++ids}`;
      return answer(200, { uploadUrl, authorizationToken: uploadUrl });
    }
    if (step === 'b2_list_file_versions') {
      const files = state.versions.filter((v) => v.fileName.startsWith(body.prefix ?? '?'));
      return answer(200, { files: files.map(({ fileId, fileName }) => ({ fileId, fileName })) });
    }
    if (step === 'b2_delete_file_version') {
      const at = state.versions.findIndex((v) => v.fileId === body.fileId);
      if (at < 0) return fail(400, 'file_not_present');
      state.versions.splice(at, 1);
      return answer(200, {});
    }
    return fail(400, 'bad_request');
  };
  const fetcher = (async (input: string | URL | Request, init: RequestInit = {}) => {
    state.most = Math.max(state.most, ++state.atOnce);
    await new Promise((r) => setTimeout(r, 1));
    try {
      return await serve(String(input), init);
    } finally {
      state.atOnce--;
    }
  }) as typeof fetch;
  return { state, fetch: fetcher };
}

function setup(
  opts: { type?: string; buckets?: unknown; keyId?: string; key?: string; rpc?: RpcCall } = {},
) {
  const provider = b2(opts);
  const stored = new Map<string, string>();
  const lines: string[] = [];
  const uploads: Array<{ contentType: string; upsert: boolean }> = [];
  /** Files that Storage fails to read, though they may be there. */
  const unreadable = new Set<string>();
  /** Files that Storage misses once, then finds. */
  const late = new Set<string>();
  const store: Files = {
    download: (bucket, name) => {
      if (unreadable.has(`${bucket}/${name}`)) {
        return Promise.resolve({ data: null, error: { status: 500, statusCode: '500' } });
      }
      const text = stored.get(`${bucket}/${name}`);
      if (late.delete(`${bucket}/${name}`)) stored.set(`${bucket}/${name}`, 'late');
      return Promise.resolve(
        text === undefined
          ? { data: null, error: { status: 400, statusCode: '404' } }
          : { data: new Blob([text]), error: null },
      );
    },
    upload: (bucket, name, body, options) => {
      uploads.push(options);
      const at = `${bucket}/${name}`;
      // As Storage does while its list still names the file.
      if (!options.upsert) return Promise.resolve({ error: { statusCode: '409' } });
      stored.set(at, new TextDecoder().decode(body));
      return Promise.resolve({ error: null });
    },
  };
  const adapter = makeAdapter({
    service: opts.rpc ?? (() => Promise.resolve({ data: true, error: null })),
    files: store,
    keyId: 'keyId' in opts ? opts.keyId : 'id',
    key: 'key' in opts ? opts.key : 'key',
    fetch: provider.fetch,
    now: () => 0,
    log: makeLogger('photo-backup', (l) => lines.push(l)),
  });
  return { adapter, b2: provider.state, stored, unreadable, late, lines, uploads };
}

Deno.test('SHA-1 is written as B2 reads it', async () => {
  assertEquals(await sha1(bytesOf('abc')), 'a9993e364706816aba3e25717850c26c9cd0d89d');
});

Deno.test('B2 answers become codes that say who acts', () => {
  assertEquals(b2Code(403, 'storage_cap_exceeded'), 'cap_exceeded');
  assertEquals(b2Code(403, 'cap_exceeded'), 'cap_exceeded');
  assertEquals(b2Code(401, 'unauthorized'), 'provider_config');
  assertEquals(b2Code(503, 'service_unavailable'), 'provider_unavailable');
  assertEquals(b2Code(429, 'too_many_requests'), 'provider_unavailable');
  assertEquals(b2Code(400, 'bad_request'), 'http_400');
});

Deno.test('the backup is off without secrets, and half a pair is a mistake', async () => {
  assertEquals(setup({ keyId: undefined, key: ' ' }).adapter.on, false);
  const half = setup({ key: undefined });
  assertEquals(half.adapter.on, true);
  assertEquals(await half.adapter.open(), err('provider_config'));
  assertEquals(half.b2.calls, []);
});

Deno.test('only a key for one private bucket is taken', async () => {
  assertEquals(await setup().adapter.open(), ok(null));
  const two = [
    { id: 'b1', name: 'one' },
    { id: 'b2', name: 'two' },
  ];
  for (const opts of [{ type: 'allPublic' }, { buckets: [] }, { buckets: two }, { key: 'wrong' }]) {
    const { adapter, b2: state, stored } = setup(opts);
    stored.set(copyName(photo(1)), 'one');
    assertEquals(await adapter.open(), err('provider_config'));
    // And nothing can be sent afterward.
    assertEquals(await adapter.copy([photo(1)]), { done: [], code: 'provider_config' });
    assertEquals(state.versions, []);
  }
});

Deno.test('a key for another bucket than the copies are in is refused', async () => {
  const asked: unknown[] = [];
  const { adapter, b2: state } = setup({
    rpc: (fn, args) => {
      asked.push([fn, args]);
      return Promise.resolve({ data: false, error: null });
    },
  });
  assertEquals(await adapter.open(), err('provider_config'));
  assertEquals(asked, [['photo_backup_store_ok', { store: 'b1' }]]);
  assertEquals(await adapter.remove([photo(1)]), { done: [], code: 'provider_config' });
  assertEquals(state.calls, ['b2_authorize_account', 'b2_list_buckets']);
});

Deno.test('photos are copied under their own names, encrypted, a few at a time', async () => {
  const { adapter, b2: state, stored } = setup();
  const photos = Array.from({ length: 11 }, (_, n) => photo(n));
  photos.forEach((p, n) => stored.set(copyName(p), `photo ${n}`));
  await adapter.open();
  const batch = await adapter.copy(photos);
  assertEquals([batch.done.length, batch.code], [11, null]);
  assertEquals(
    state.versions.map((v) => v.fileName).sort(),
    photos.map((p) => `posts/${p.name}`).sort(),
  );
  assertEquals(state.encrypted, true);
  assertEquals(state.most, LANES);
  // One upload address per lane, not per photo.
  assertEquals(state.calls.filter((c) => c === 'b2_get_upload_url').length, LANES);
});

Deno.test('a refused upload gets a new address and one more try', async () => {
  const { adapter, b2: state, stored } = setup();
  stored.set(copyName(photo(1)), 'one');
  await adapter.open();
  state.refuse.b2_upload_file = [[503, 'service_unavailable']];
  assertEquals(await adapter.copy([photo(1)]), { done: [photo(1)], code: null });
  assertEquals(state.calls.slice(-4), [
    'b2_get_upload_url',
    'b2_upload_file',
    'b2_get_upload_url',
    'b2_upload_file',
  ]);
});

Deno.test(
  'an outage or a full bucket stops the batch, and an unreadable photo does not',
  async () => {
    const photos = Array.from({ length: 20 }, (_, n) => photo(n));
    const down = setup();
    photos.forEach((p) => down.stored.set(copyName(p), 'x'));
    await down.adapter.open();
    down.b2.refuse.b2_upload_file = Array.from({ length: 99 }, () => [503, 'service_unavailable']);
    assertEquals(await down.adapter.copy(photos), { done: [], code: 'provider_unavailable' });
    const tries = down.b2.calls.filter((c) => c === 'b2_upload_file').length;
    assertEquals(tries >= 2 * FAILS && tries <= 4 * LANES, true, String(tries));

    const full = setup();
    photos.forEach((p) => full.stored.set(copyName(p), 'x'));
    await full.adapter.open();
    full.b2.refuse.b2_get_upload_url = Array.from({ length: 99 }, () => [
      403,
      'storage_cap_exceeded',
    ]);
    assertEquals(await full.adapter.copy(photos), { done: [], code: 'cap_exceeded' });
    assertEquals(full.b2.calls.filter((c) => c === 'b2_get_upload_url').length, LANES);

    const one = setup();
    photos.slice(1).forEach((p) => one.stored.set(copyName(p), 'x'));
    await one.adapter.open();
    const batch = await one.adapter.copy(photos);
    assertEquals([batch.done.length, batch.code], [19, 'photo_gone']);

    const slow = setup();
    photos.forEach((p) => slow.stored.set(copyName(p), 'x'));
    await slow.adapter.open();
    // A passing outage costs no photo.
    slow.b2.refuse.b2_upload_file = [
      [503, 'service_unavailable'],
      [503, 'service_unavailable'],
    ];
    assertEquals((await slow.adapter.copy(photos)).done.length, 20);
  },
);

Deno.test('a delete takes every version of that copy and no other', async () => {
  const { adapter, b2: state, stored } = setup();
  const near: PhotoFile = { bucket: 'posts', name: `${photo(1).name}.other` };
  for (const p of [photo(1), photo(2), near]) stored.set(copyName(p), 'x');
  await adapter.open();
  await adapter.copy([photo(1), photo(2), near]);
  await adapter.copy([photo(1)]);
  assertEquals(state.versions.length, 4);
  assertEquals(await adapter.remove([photo(1)]), { done: [photo(1)], code: null });
  assertEquals(state.versions.map((v) => v.fileName).sort(), [copyName(near), copyName(photo(2))]);
  // Gone already, by listing or between the listing and the delete: done.
  assertEquals(await adapter.remove([photo(1)]), { done: [photo(1)], code: null });
  state.refuse.b2_delete_file_version = [[400, 'file_not_present']];
  assertEquals(await adapter.remove([photo(2)]), { done: [photo(2)], code: null });
  state.refuse.b2_delete_file_version = [[401, 'unauthorized']];
  assertEquals(await adapter.remove([near]), { done: [], code: 'provider_config' });
});

Deno.test('a lost photo comes back as it was, even while Storage lists it', async () => {
  const { adapter, stored, unreadable, uploads, b2: state } = setup();
  stored.set(copyName(photo(1)), 'the photo');
  stored.set(copyName(photo(2)), 'another');
  stored.set(copyName(photo(4)), 'newer');
  await adapter.open();
  await adapter.copy([photo(1), photo(2), photo(4)]);
  stored.delete(copyName(photo(1)));
  unreadable.add(copyName(photo(4)));
  // One is lost, one is there, one has no copy, one can't be read just now.
  const batch = await adapter.restore([photo(1), photo(2), photo(3), photo(4)]);
  assertEquals(batch.done.map((p) => p.name).sort(), [photo(1).name, photo(2).name]);
  assertEquals(batch.restored, 1);
  assertEquals(['http_404', 'storage'].includes(batch.code ?? ''), true);
  assertEquals(stored.get(copyName(photo(1))), 'the photo');
  // Only what is surely gone is written.
  assertEquals(uploads, [{ contentType: 'image/jpeg', upsert: true }]);
  assertEquals(state.calls.filter((c) => c === 'download').length, 2);
});

Deno.test('a run puts back a lost photo whose copy a restored database forgot', async () => {
  const { adapter, stored, late, uploads } = setup();
  stored.set(copyName(photo(1)), 'the photo');
  await adapter.open();
  await adapter.copy([photo(1)]);
  stored.clear();
  assertEquals(await adapter.copy([photo(1)]), { done: [photo(1)], code: null });
  assertEquals(stored.get(copyName(photo(1))), 'the photo');
  assertEquals(uploads.length, 1);
  assertEquals(await adapter.copy([photo(2)]), { done: [], code: 'photo_gone' });
  // Storage finds it on the second look: it has no copy, so it is not done.
  late.add(copyName(photo(3)));
  assertEquals(await adapter.copy([photo(3)]), { done: [], code: 'storage' });
});

Deno.test('gone is one answer; every other error leaves the file alone', () => {
  assertEquals(isGone({ status: 400, statusCode: '404' }), true);
  assertEquals(isGone({ status: 404 }), true);
  assertEquals(isGone({ status: 400, statusCode: 'NoSuchKey' }), true);
  for (const error of [null, {}, { status: 500 }, { status: 403, statusCode: '403' }]) {
    assertEquals(isGone(error), false);
  }
});

Deno.test('a damaged copy is not put back', async () => {
  const { adapter, stored, b2: state } = setup();
  stored.set(copyName(photo(1)), 'the photo');
  await adapter.open();
  await adapter.copy([photo(1)]);
  stored.clear();
  const version = state.versions[0]!;
  const real = version.body;
  // The first read is what the SHA-1 is worked out from; then the bytes change.
  let reads = 0;
  Object.defineProperty(version, 'body', { get: () => (reads++ === 0 ? bytesOf('oops') : real) });
  assertEquals(await adapter.restore([photo(1)]), {
    done: [],
    code: 'copy_damaged',
    restored: 0,
  });
  assertEquals(stored.size, 0);
});

Deno.test('the log names no photo, account or key', async () => {
  const { adapter, lines, b2: state } = setup();
  await adapter.open();
  state.refuse.b2_list_file_versions = [[401, 'unauthorized']];
  await adapter.copy([photo(1)]);
  await adapter.remove([photo(1)]);
  await adapter.restore([photo(1)]);
  assertEquals(lines.length > 2, true);
  for (const secret of ['acct', 'feed.jpg', 'token', 'nouzot photos', 'pod.test']) {
    assertEquals(lines.join('\n').includes(secret), false, secret);
  }
});

Deno.test('the adapter calls the backup and job RPCs', async () => {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const state = { copies: 5, overdue: 1, stale: 0, missing: 2, lost: 0, unchecked: 4 };
  const replies: Record<string, unknown> = {
    job_start: 3,
    photo_backup_claim: [photo(1)],
    photo_backup_state: [state],
    photo_backup_store_ok: true,
    photo_backup_copied: 1,
    photo_backup_forget: 1,
  };
  const { adapter } = setup({
    rpc: (fn, args) => {
      calls.push([fn, args]);
      return Promise.resolve({ data: replies[fn] ?? null, error: null });
    },
  });
  const stats = {
    ...{ off: false, copied: 0, removed: 0, failed: 0 },
    ...{ overdue: 0, stale: 0, missing: 0, lost: 0 },
  };
  assertEquals(await adapter.open(), ok(null));
  assertEquals(await adapter.startRun(), ok(3));
  assertEquals(await adapter.claim(), ok([photo(1)]));
  assertEquals(await adapter.markCopied([photo(1)]), ok(1));
  assertEquals(await adapter.expired(), ok([]));
  assertEquals(await adapter.forget([photo(1)]), ok(1));
  assertEquals(await adapter.state(), ok(state));
  assertEquals(await adapter.unchecked(), ok([]));
  assertEquals(await adapter.markChecked([photo(1)]), ok(1));
  assertEquals(await adapter.finishRun(3, 'ok', stats), ok(null));
  assertEquals(calls, [
    ['photo_backup_store_ok', { store: 'b1' }],
    ['job_start', { job: 'photo-backup' }],
    ['photo_backup_claim', { store: 'b1', n: 1000 }],
    ['photo_backup_copied', { files: [photo(1)], checked: false }],
    ['photo_backup_expired', { n: 1000 }],
    ['photo_backup_forget', { files: [photo(1)] }],
    ['photo_backup_state', {}],
    ['photo_backup_unchecked', { n: 1000 }],
    ['photo_backup_copied', { files: [photo(1)], checked: true }],
    ['job_finish', { run_id: 3, status: 'ok', stats, error: null }],
  ]);
});
