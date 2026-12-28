// Outside calls for photo-backup: the backup RPCs, Supabase Storage, and Backblaze B2.
//
// B2's own API (backblaze.com/apidocs), not the S3 one: B2 checks each upload against its
// SHA-1, and a delete removes the file instead of hiding it. The key must open one bucket
// only, so a leaked one reaches nothing else, and no bucket name has to be configured.

import { callRpc, type RpcCall } from '../_shared/db.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import { type BackupAdapter, type Batch, type PhotoFile, type State, stops } from './handler.ts';

export const AUTHORIZE = 'https://api.backblazeb2.com/b2api/v4/b2_authorize_account';
export const TIMEOUT_MS = 10_000;
/** Files at once. Each has its own upload address, as B2 asks. */
export const LANES = 4;

/** Supabase Storage, one bucket at a time. */
export interface Files {
  download(bucket: string, name: string): PromiseLike<{ data: Blob | null; error: unknown }>;
  upload(
    bucket: string,
    name: string,
    body: Uint8Array<ArrayBuffer>,
    options: { contentType: string; upsert: boolean },
  ): PromiseLike<{ error: { message?: string; statusCode?: string } | null }>;
}

export interface BackupDeps {
  service: RpcCall;
  files: Files;
  /** KV_BACKUP_B2_KEY_ID and KV_BACKUP_B2_KEY. */
  keyId: string | undefined;
  key: string | undefined;
  fetch: typeof fetch;
  now: () => number;
  log: Logger;
}

interface Account {
  api: string;
  downloads: string;
  token: string;
  bucketId: string;
  bucketName: string;
}

interface Authorized {
  accountId?: string;
  authorizationToken?: string;
  apiInfo?: {
    storageApi?: {
      apiUrl?: string;
      downloadUrl?: string;
      allowed?: { buckets?: { id?: string; name?: string | null }[] | null };
    };
  };
}

interface UploadUrl {
  uploadUrl: string;
  authorizationToken: string;
}

/** The copy's name in the bucket. */
export const copyName = (file: PhotoFile) => `${file.bucket}/${file.name}`;

const encodeName = (name: string) => name.split('/').map(encodeURIComponent).join('/');

export async function sha1(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** One word for what B2 answered: whose turn it is to act, and whether others will fail. */
export function b2Code(status: number, code: string): string {
  if (code.endsWith('cap_exceeded')) return 'cap_exceeded';
  if (status === 401 || status === 403) return 'provider_config';
  if (status === 408 || status === 429 || status >= 500) return 'provider_unavailable';
  return `http_${status}`;
}

export function makeAdapter(deps: BackupDeps): BackupAdapter {
  const keyId = deps.keyId?.trim();
  const key = deps.key?.trim();
  let account: Account | null = null;

  /** A call to B2: the response when it is 2xx, else a code. Its text is never logged. */
  const call = async (step: string, url: string, init: RequestInit): Promise<Result<Response>> => {
    let code: string;
    let reason = '';
    try {
      const res = await deps.fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) return ok(res);
      const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
      // B2's own codes only: letters, digits and underscores.
      if (typeof body?.code === 'string' && /^\w{1,60}$/.test(body.code)) reason = body.code;
      code = b2Code(res.status, reason);
    } catch (e) {
      const name = (e as { name?: unknown } | null)?.name;
      code = name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network';
    }
    // Deleting what is already gone is not trouble.
    if (reason !== 'file_not_present') deps.log('warn', 'b2_refused', { step, code, reason });
    return err(reason === 'file_not_present' ? reason : code);
  };

  const json = async <T>(step: string, url: string, init: RequestInit): Promise<Result<T>> => {
    const res = await call(step, url, init);
    if (!res.ok) return res;
    try {
      return ok((await res.value.json()) as T);
    } catch {
      return err('provider_unavailable');
    }
  };

  const post = <T>(on: Account, step: string, body: Record<string, unknown>) =>
    json<T>(step, `${on.api}/b2api/v4/${step}`, {
      method: 'POST',
      headers: { authorization: on.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  const refuse = (reason: string): Result<never> => {
    deps.log('error', 'backup_config', { reason });
    return err('provider_config');
  };

  const open = async (): Promise<Result<null>> => {
    if (!keyId || !key) return refuse('one_secret_missing');
    const auth = await json<Authorized>('b2_authorize_account', AUTHORIZE, {
      headers: { authorization: `Basic ${btoa(`${keyId}:${key}`)}` },
    });
    if (!auth.ok) return auth;
    const api = auth.value.apiInfo?.storageApi;
    const buckets = api?.allowed?.buckets ?? [];
    const bucket = buckets[0];
    if (buckets.length !== 1 || !bucket?.id || !bucket.name) return refuse('key_not_one_bucket');
    if (!api?.apiUrl || !api.downloadUrl || !auth.value.authorizationToken) {
      return err('provider_unavailable');
    }
    const on: Account = {
      api: api.apiUrl,
      downloads: api.downloadUrl,
      token: auth.value.authorizationToken,
      bucketId: bucket.id,
      bucketName: bucket.name,
    };
    // Private posts have photos too: never copy into a bucket that anyone can read.
    const listed = await post<{ buckets?: { bucketType?: string }[] }>(on, 'b2_list_buckets', {
      accountId: auth.value.accountId,
      bucketId: on.bucketId,
    });
    if (!listed.ok) return listed;
    if (listed.value.buckets?.[0]?.bucketType !== 'allPrivate') return refuse('bucket_not_private');
    account = on;
    return ok(null);
  };

  /** Runs `one` on the files, LANES at a time, until one fails in a way the rest would. */
  const inLanes = async <S>(
    files: PhotoFile[],
    lane: () => S,
    one: (on: Account, file: PhotoFile, state: S) => Promise<Result<null>>,
  ): Promise<Batch> => {
    const on = account;
    if (!on) return { done: [], code: 'provider_config' };
    const done: PhotoFile[] = [];
    let code: string | null = null;
    let next = 0;
    let halted = false;
    await Promise.all(
      Array.from({ length: Math.min(LANES, files.length) }, async () => {
        const state = lane();
        for (let file = files[next++]; file; file = halted ? undefined : files[next++]) {
          let result: Result<null>;
          try {
            result = await one(on, file, state);
          } catch {
            result = err('unknown');
          }
          if (result.ok) {
            done.push(file);
            continue;
          }
          halted ||= stops(result.code);
          // What stopped the work says more than one file's trouble.
          if (code === null || (halted && !stops(code))) code = result.code;
        }
      }),
    );
    return { done, code };
  };

  const copyOne = async (
    on: Account,
    file: PhotoFile,
    lane: { to: UploadUrl | null },
  ): Promise<Result<null>> => {
    const { data, error } = await deps.files.download(file.bucket, file.name);
    if (error || !data) {
      deps.log('warn', 'photo_not_read', { bucket: file.bucket });
      return err('storage');
    }
    const bytes = new Uint8Array(await data.arrayBuffer());
    const sum = await sha1(bytes);
    let last: Result<null> = err('provider_unavailable');
    // B2 asks for a new address and another try whenever an upload is refused.
    for (let tries = 0; tries < 2; tries++) {
      if (!lane.to) {
        const got = await post<UploadUrl>(on, 'b2_get_upload_url', { bucketId: on.bucketId });
        if (!got.ok) {
          last = got;
          if (got.code === 'cap_exceeded') return got;
          continue;
        }
        lane.to = got.value;
      }
      const sent = await call('b2_upload_file', lane.to.uploadUrl, {
        method: 'POST',
        headers: {
          authorization: lane.to.authorizationToken,
          'x-bz-file-name': encodeName(copyName(file)),
          'content-type': 'image/jpeg',
          'x-bz-content-sha1': sum,
          'x-bz-server-side-encryption': 'AES256',
        },
        body: bytes,
      });
      if (sent.ok) {
        await sent.value.body?.cancel().catch(() => {});
        return ok(null);
      }
      lane.to = null;
      last = sent;
      if (sent.code === 'cap_exceeded') return sent;
    }
    return last;
  };

  /** Every version of the copy goes: a run that died after an upload may have left two. */
  const removeOne = async (on: Account, file: PhotoFile): Promise<Result<null>> => {
    const name = copyName(file);
    const listed = await post<{ files?: { fileId: string; fileName: string }[] }>(
      on,
      'b2_list_file_versions',
      { bucketId: on.bucketId, prefix: name, startFileName: name, maxFileCount: 100 },
    );
    if (!listed.ok) return listed;
    for (const { fileId, fileName } of listed.value.files ?? []) {
      if (fileName !== name) continue;
      const gone = await post<unknown>(on, 'b2_delete_file_version', { fileName, fileId });
      if (!gone.ok && gone.code !== 'file_not_present') return gone;
    }
    return ok(null);
  };

  const restoreOne = async (on: Account, file: PhotoFile): Promise<Result<null>> => {
    const res = await call(
      'b2_download_file_by_name',
      `${on.downloads}/file/${encodeURIComponent(on.bucketName)}/${encodeName(copyName(file))}`,
      { headers: { authorization: on.token } },
    );
    if (!res.ok) return res;
    const bytes = new Uint8Array(await res.value.arrayBuffer());
    if ((await sha1(bytes)) !== res.value.headers.get('x-bz-content-sha1')) {
      deps.log('error', 'copy_damaged', { bucket: file.bucket });
      return err('copy_damaged');
    }
    const { error } = await deps.files.upload(file.bucket, file.name, bytes, {
      contentType: 'image/jpeg',
      upsert: false,
    });
    // Already there: someone, or an earlier try, put it back.
    if (!error || error.statusCode === '409') return ok(null);
    deps.log('warn', 'photo_not_written', { bucket: file.bucket });
    return err('storage');
  };

  const list = async (fn: string, n: number): Promise<Result<PhotoFile[]>> => {
    const rows = await callRpc<PhotoFile[] | null>(deps.service, fn, { n });
    return rows.ok ? ok(rows.value ?? []) : rows;
  };
  const note = (fn: string, files: PhotoFile[]) => callRpc<number>(deps.service, fn, { files });

  return {
    on: Boolean(keyId || key),
    now: deps.now,
    startRun: () => callRpc<number>(deps.service, 'job_start', { job: 'photo-backup' }),
    open,
    claim: () => list('photo_backup_claim', 1000),
    copy: (files) => inLanes(files, () => ({ to: null as UploadUrl | null }), copyOne),
    markCopied: (files) => note('photo_backup_copied', files),
    expired: () => list('photo_backup_expired', 200),
    remove: (files) => inLanes(files, () => null, removeOne),
    forget: (files) => note('photo_backup_forget', files),
    state: async () => {
      const rows = await callRpc<State[] | null>(deps.service, 'photo_backup_state');
      if (!rows.ok) return rows;
      const row = rows.value?.[0];
      return row ? ok(row) : err('unknown');
    },
    missing: () => list('photo_backup_missing', 1000),
    restore: (files) => inLanes(files, () => null, restoreOne),
    finishRun: async (runId, status, stats, error) => {
      const done = await callRpc<null>(deps.service, 'job_finish', {
        run_id: runId,
        status,
        stats,
        error: error ?? null,
      });
      return done.ok ? ok(null) : done;
    },
  };
}
