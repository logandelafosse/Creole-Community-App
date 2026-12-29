// The one way modules talk to the database: views for reads, RPCs for writes,
// both in the `api` schema. Nothing here throws; every call returns a Result.
// The raw client is not exported, so `.from(...).insert(...)` can't be written
// against it (and lint rejects table writes anywhere).
import { createClient as createSupabase } from '@supabase/supabase-js';

import { watchSignIn, type OnAnswer } from './answered';
import type { Database } from './database.types';
import { err, errorCode, ok, thrownCode, type DbError, type Result } from './result';
import { fetchWithLimit } from './timeLimit';

type ApiShape = {
  api: {
    Views: Record<string, { Row: unknown }>;
    Functions: Record<string, { Args: unknown; Returns: unknown }>;
  };
};

export type ViewName<DB extends ApiShape> = keyof DB['api']['Views'] & string;
export type ViewRow<DB extends ApiShape, V extends ViewName<DB>> = DB['api']['Views'][V]['Row'];
export type RpcName<DB extends ApiShape> = keyof DB['api']['Functions'] & string;
export type RpcArgs<DB extends ApiShape, F extends RpcName<DB>> = DB['api']['Functions'][F]['Args'];
export type RpcReturns<
  DB extends ApiShape,
  F extends RpcName<DB>,
> = DB['api']['Functions'][F]['Returns'];

/** Where the session lives: SecureStore on phones, localStorage on web. The app passes it in. */
export type StorageAdapter = {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
};

type Scalar = string | number | boolean | null;

/** The filters a read may add to a view query. Each returns the query for chaining. */
export type ViewQuery = {
  eq(column: string, value: Scalar): ViewQuery;
  neq(column: string, value: Scalar): ViewQuery;
  gt(column: string, value: Scalar): ViewQuery;
  gte(column: string, value: Scalar): ViewQuery;
  lt(column: string, value: Scalar): ViewQuery;
  lte(column: string, value: Scalar): ViewQuery;
  in(column: string, values: readonly Scalar[]): ViewQuery;
  is(column: string, value: boolean | null): ViewQuery;
  ilike(column: string, pattern: string): ViewQuery;
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }): ViewQuery;
  limit(count: number): ViewQuery;
  range(from: number, to: number): ViewQuery;
};

export type ClientOptions = {
  url: string;
  publishableKey: string;
  storage: StorageAdapter;
  /** Tests pass a fake fetch; the app leaves it out. */
  fetch?: typeof fetch;
  /** Web only: finish an OAuth redirect from the page URL (`?code=`). Phones leave it off. */
  detectSessionInUrl?: boolean;
  /** Told the code of each RPC, view read and Edge Function call that failed, before its caller is. */
  onFailure?: (code: string) => void;
  /** Told how each RPC, file upload and sign-in call ended, and how long it took. */
  onAnswer?: OnAnswer;
};

export type Client<DB extends ApiShape = Database> = {
  rpc<F extends RpcName<DB>>(name: F, args: RpcArgs<DB, F>): Promise<Result<RpcReturns<DB, F>>>;
  view<V extends ViewName<DB>>(
    name: V,
    query?: (q: ViewQuery) => ViewQuery,
  ): Promise<Result<ViewRow<DB, V>[]>>;
  /** Call an Edge Function as the signed-in member. It answers with a Result of its own. */
  invoke<T>(name: string, body: Record<string, unknown>): Promise<Result<T>>;
  /** Sign-in and session calls (used by the identity module). */
  auth: ReturnType<typeof createSupabase>['auth'];
  /** File storage. Only the media module uses it (lint enforces this). */
  storage: FileStorage;
  /** Live broadcasts on private Realtime channels. */
  realtime: Realtime;
};

/** A channel's state, as Realtime reports it. It rejoins by itself after an error. */
export type ChannelStatus = 'SUBSCRIBED' | 'TIMED_OUT' | 'CLOSED' | 'CHANNEL_ERROR';

export type Realtime = {
  /**
   * Join `topic` as a private channel and hear its `event` broadcasts. The join
   * carries the session's token, so the database's policy decides who may
   * listen. One channel per topic per client: share it rather than join twice.
   * Gives a function that leaves the channel.
   */
  listen(
    topic: string,
    event: string,
    onEvent: (payload: Record<string, unknown>) => void,
    onStatus: (status: ChannelStatus) => void,
  ): () => void;
};

/** Upload and link to files in a Storage bucket. Uploads never overwrite. */
export type FileStorage = {
  upload(
    bucket: string,
    path: string,
    body: Uint8Array,
    contentType: string,
  ): Promise<Result<null>>;
  /** Link to a file in a public bucket. */
  publicUrl(bucket: string, path: string): string;
  /** Link to a file in a private bucket, good for `seconds`. */
  signedUrl(bucket: string, path: string, seconds: number): Promise<Result<string>>;
  /** Links to many files in one request, in order; null for a file that could not be signed. */
  signedUrls(bucket: string, paths: string[], seconds: number): Promise<Result<(string | null)[]>>;
};

type StorageError = {
  message?: string;
  statusCode?: string | number;
  status?: number;
  /** What fetch threw, when there was no answer. */
  originalError?: unknown;
} | null;

/** Storage reports HTTP-style statuses; map them to the same stable codes. */
export function storageErrorCode(error: StorageError): string {
  if (!error) return 'unknown';
  const status = Number(error.statusCode ?? error.status);
  if (status === 400) return 'invalid';
  if (status === 401) return 'unauthenticated';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 413) return 'too_large';
  if (status === 415) return 'invalid';
  if (/^(TypeError|FetchError):/.test(error.message ?? '')) return 'network';
  const lost = thrownCode(error.originalError);
  return lost === 'unknown' ? 'upload_failed' : lost;
}

type Settled = { data: unknown; error: DbError | null };

/** A function's own refusal ({ ok: false, code }) from an HTTP error's response, if any. */
async function replyOf(error: { context?: unknown }): Promise<unknown> {
  try {
    return error.context instanceof Response ? await error.context.json() : null;
  } catch {
    return null;
  }
}

async function settle<T>(run: () => PromiseLike<Settled>): Promise<Result<T>> {
  try {
    const { data, error } = await run();
    return error ? err(errorCode(error)) : ok(data as T);
  } catch (thrown) {
    return err(thrownCode(thrown));
  }
}

export function createClient<DB extends ApiShape = Database>(opts: ClientOptions): Client<DB> {
  const supabase = createSupabase(opts.url, opts.publishableKey, {
    db: { schema: 'api' },
    auth: {
      storage: opts.storage,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: opts.detectSessionInUrl ?? false,
      // Browser sign-in returns a one-time code that the app exchanges for a session.
      flowType: 'pkce',
    },
    global: {
      fetch: watchSignIn(
        fetchWithLimit(opts.fetch ?? ((input, init) => globalThis.fetch(input, init))),
        (answered) => opts.onAnswer?.(answered),
      ),
    },
  });

  // Loose view of the client: the typed surface is Client<DB> above.
  const db = supabase as unknown as {
    rpc(name: string, args: unknown): PromiseLike<Settled>;
    from(name: string): { select(columns: string): ViewQuery & PromiseLike<Settled> };
  };

  // A database without migration 0150 has no create call that takes a key. Nothing ran
  // then (the call wasn't found), so it goes again without one, as the app sent it before.
  const call = async (name: string, args: unknown): Promise<Settled> => {
    const first = await db.rpc(name, args);
    const { key, ...rest } = (args ?? {}) as Record<string, unknown>;
    return key !== undefined && first.error?.code === 'PGRST202' ? db.rpc(name, rest) : first;
  };

  const invoke = async <T>(name: string, body: Record<string, unknown>): Promise<Result<T>> => {
    try {
      const { data, error } = await supabase.functions.invoke(name, { body });
      const reply = (error ? await replyOf(error) : data) as Partial<Result<T>> | null;
      if (reply?.ok === true) return ok((reply as { value: T }).value);
      if (reply?.ok === false && typeof reply.code === 'string') return err(reply.code);
      if (error?.name !== 'FunctionsFetchError') return err('unknown');
      return err(thrownCode(error.context) === 'timeout' ? 'timeout' : 'network');
    } catch (thrown) {
      return err(thrownCode(thrown));
    }
  };

  async function told<T>(call: Promise<Result<T>>): Promise<Result<T>> {
    const res = await call;
    if (!res.ok) opts.onFailure?.(res.code);
    return res;
  }

  async function answered<T>(
    call: string,
    run: () => Promise<Result<T>>,
    args?: unknown,
  ): Promise<Result<T>> {
    const from = Date.now();
    const res = await run();
    const ms = Date.now() - from;
    opts.onAnswer?.({
      call,
      code: res.ok ? null : res.code,
      ms,
      args,
      value: res.ok ? res.value : undefined,
    });
    return res;
  }

  return {
    rpc: (name, args) => told(answered(name, () => settle(() => call(name, args)), args)),
    view: (name, query) =>
      told(
        settle(() => {
          const base = db.from(name).select('*');
          return (query ? query(base) : base) as unknown as PromiseLike<Settled>;
        }),
      ),
    invoke: (name, body) => told(invoke(name, body)),
    auth: supabase.auth,
    realtime: {
      listen: (topic, event, onEvent, onStatus) => {
        let channel: ReturnType<typeof supabase.channel> | null = null;
        let left = false;
        // Realtime hands back a channel on the same topic even while it is still
        // leaving, and that one never reports to a new subscriber: remove it first.
        // So keep one caller per topic: a second listen would close the first.
        const stale = supabase.getChannels().filter((c) => c.topic === `realtime:${topic}`);
        // Set the session's token first: a private join without it is refused.
        void Promise.all(stale.map((c) => supabase.removeChannel(c)))
          .then(() => supabase.realtime.setAuth())
          .catch(() => undefined)
          .then(() => {
            if (left) return;
            channel = supabase
              .channel(topic, { config: { private: true } })
              .on('broadcast', { event }, (msg) =>
                onEvent((msg.payload ?? {}) as Record<string, unknown>),
              )
              .subscribe((status) => onStatus(status));
          });
        return () => {
          left = true;
          if (channel) void supabase.removeChannel(channel).catch(() => undefined);
        };
      },
    },
    storage: {
      upload: (bucket, path, body, contentType) =>
        answered(
          'upload',
          async () => {
            try {
              const { error } = await supabase.storage
                .from(bucket)
                .upload(path, body, { contentType, upsert: false });
              return error ? err(storageErrorCode(error as StorageError)) : ok(null);
            } catch (thrown) {
              return err(thrownCode(thrown));
            }
          },
          { path },
        ),
      publicUrl: (bucket, path) => supabase.storage.from(bucket).getPublicUrl(path).data.publicUrl,
      signedUrl: async (bucket, path, seconds) => {
        try {
          const { data, error } = await supabase.storage
            .from(bucket)
            .createSignedUrl(path, seconds);
          return error || !data ? err(storageErrorCode(error as StorageError)) : ok(data.signedUrl);
        } catch (thrown) {
          return err(thrownCode(thrown));
        }
      },
      signedUrls: async (bucket, paths, seconds) => {
        if (paths.length === 0) return ok([]);
        try {
          const { data, error } = await supabase.storage
            .from(bucket)
            .createSignedUrls(paths, seconds);
          if (error || !data) return err(storageErrorCode(error as StorageError));
          return ok(data.map((file) => (file.error ? null : file.signedUrl)));
        } catch (thrown) {
          return err(thrownCode(thrown));
        }
      },
    },
  };
}
