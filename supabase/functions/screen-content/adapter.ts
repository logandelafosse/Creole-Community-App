// Outside calls for screen-content: the server RPCs and the provider.
// The provider is an OpenAI-moderation-style endpoint, used only when its key
// (KV_SCREENING_API_KEY) is set; without one, screening is off. Swap the
// provider here; the handler and the database don't change.
//
// Before the key is ever set, the owner confirms the provider and updates the
// privacy notice: post and comment text goes to the provider. No provider
// covers Kouri-Vini, and French coverage is unverified.
//
// Provider replies: 429 and 5xx are outages (retried); 401 and 403 mean the
// key is wrong (provider_config: logged as an error, and treated as an outage
// so it is retried and trips the dispatcher's breaker). 413, and a 400 whose
// error names the input (error.param "input", or an input error code), mean
// the provider will never take this text (provider_rejected: logged as a
// warning with the status only, and left for a moderator). Any other 400 is
// the setup's fault, so provider_config too. Any other refusal is
// provider_refused (retried).

import { callRpc, type RpcCall } from '../_shared/db.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import type { BacklogItem, ScreenAdapter, Subject, Verdict } from './handler.ts';

export const MODERATION_URL = 'https://api.openai.com/v1/moderations';
export const MODERATION_MODEL = 'omni-moderation-latest';

export interface ScreenDeps {
  /** RPCs with the service key. */
  service: RpcCall;
  /** The provider's key; screening is off when it is missing. */
  providerKey: string | undefined;
  fetch: typeof fetch;
  log: Logger;
  now?: () => number;
}

type SubjectRow = { text: string | null; text_hash: string | null; timeout_ms: number | null };

type BacklogRow = { subject_type: string; subject_id: string };

/** Error codes by which the provider says the input itself is at fault. */
const INPUT_ERROR_CODES: ReadonlySet<unknown> = new Set([
  'string_above_max_length',
  'context_length_exceeded',
  'invalid_input',
]);

type ErrorReply = { error?: { param?: unknown; code?: unknown } | string };

/** Whether a 400 reply blames the input rather than the request or the model. */
async function blamesInput(res: Response): Promise<boolean> {
  try {
    const error = ((await res.json()) as ErrorReply | null)?.error;
    if (typeof error !== 'object' || error === null) return false;
    return error.param === 'input' || INPUT_ERROR_CODES.has(error.code);
  } catch {
    return false;
  }
}

type ModerationReply = {
  results?: Array<{ flagged?: unknown; categories?: Record<string, unknown> }>;
};

/** One provider call. The text goes only here, never to a log. */
export async function moderate(
  key: string,
  text: string,
  timeoutMs: number,
  fetchFn: typeof fetch,
  log?: Logger,
): Promise<Result<Verdict>> {
  let res: Response;
  try {
    res = await fetchFn(MODERATION_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODERATION_MODEL, input: text }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name;
    return err(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network');
  }
  if (!res.ok) {
    const rejected = res.status === 413 || (res.status === 400 && (await blamesInput(res)));
    await res.body?.cancel().catch(() => {});
    if (res.status === 429 || res.status >= 500) return err('provider_unavailable');
    // Only the status is logged: never the text, nor the provider's message.
    if (rejected) {
      log?.('warn', 'screening_provider_rejected', { status: res.status });
      return err('provider_rejected');
    }
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      // It will never work until someone fixes the key or the request.
      log?.('error', 'screening_provider_config', { status: res.status });
      return err('provider_config');
    }
    return err('provider_refused');
  }
  let reply: ModerationReply;
  try {
    reply = (await res.json()) as ModerationReply;
  } catch {
    return err('provider_invalid');
  }
  const first = reply.results?.[0];
  if (!first || typeof first.flagged !== 'boolean') return err('provider_invalid');
  const categories = Object.entries(first.categories ?? {})
    .filter(([, hit]) => hit === true)
    .map(([name]) => name);
  return ok({ flagged: first.flagged, categories });
}

export function makeAdapter(deps: ScreenDeps): ScreenAdapter {
  const key = deps.providerKey || null;
  return {
    provider: key ? 'openai' : null,
    subject: async (type, id) => {
      const rows = await callRpc<SubjectRow[] | null>(deps.service, 'screening_subject', {
        subject_type: type,
        subject_id: id,
      });
      if (!rows.ok) return rows;
      const r = rows.value?.[0];
      if (!r?.text || !r.text_hash) return ok(null);
      const subject: Subject = {
        text: r.text,
        textHash: r.text_hash,
        timeoutMs: r.timeout_ms ?? 8000,
      };
      return ok(subject);
    },
    screen: (text, timeoutMs) => {
      if (!key) return Promise.resolve(err('provider_off'));
      return moderate(key, text, timeoutMs, deps.fetch, deps.log);
    },
    record: (type, id, textHash, result) =>
      callRpc<string>(deps.service, 'record_screening', {
        subject_type: type,
        subject_id: id,
        text_hash: textHash,
        result,
      }),
    backlog: async () => {
      const rows = await callRpc<BacklogRow[] | null>(deps.service, 'screening_backlog', {});
      if (!rows.ok) return rows;
      const items: BacklogItem[] = [];
      for (const r of rows.value ?? []) {
        if (r.subject_type === 'post' || r.subject_type === 'comment') {
          items.push({ type: r.subject_type, id: r.subject_id });
        }
      }
      return ok(items);
    },
    now: deps.now ?? Date.now,
    startRun: () => callRpc<number>(deps.service, 'job_start', { job: 'screening-sweep' }),
    finishRun: async (runId, status, stats, error) => {
      const done = await callRpc<null>(deps.service, 'job_finish', {
        run_id: runId,
        status,
        stats,
        error: error ?? null,
      });
      if (!done.ok) deps.log('error', 'run_not_recorded', { run_id: runId, code: done.code });
      return done.ok ? ok(null) : done;
    },
  };
}
