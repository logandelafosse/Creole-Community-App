// Outside calls for send-push: the push RPCs and the Expo push service.
// Sending needs no secret. If the Expo project turns on enhanced push
// security, set the function secret EXPO_ACCESS_TOKEN (a person step); it is
// sent as a bearer token when present.
//
// Expo replies: 429 and 5xx are outages (provider_unavailable, retried);
// 401 and 403 mean the access token is wrong (provider_config); a refusal
// whose error says DeviceNotRegistered is provider_bad_token; any other
// refusal, or a reply with no data, is provider_refused (the handler then
// sends one message at a time). A reply with more or fewer tickets than
// messages is provider_mismatch: Expo may have sent them, so the handler
// doesn't send them again. A ticket saying
// InvalidCredentials (the FCM or APNs keys in EAS) is logged at error level.
// Logs carry counts and Expo's error codes only, never a push's text or a token.

import { callRpc, type RpcCall } from '../_shared/db.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import type { PushAdapter, PushJob, PushMessage, Receipt, Ticket } from './handler.ts';

export const EXPO_SEND_URL = 'https://exp.host/--/api/v2/push/send';
export const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';
export const EXPO_TIMEOUT_MS = 10_000;

export interface PushDeps {
  /** RPCs with the service key. */
  service: RpcCall;
  /** EXPO_ACCESS_TOKEN, when the project requires one. */
  accessToken: string | undefined;
  fetch: typeof fetch;
  log: Logger;
}

type ExpoError = { status?: unknown; id?: unknown; details?: { error?: unknown } };

/** Expo's code for a device that is gone. */
const DEAD = 'DeviceNotRegistered';

const errorCode = (item: ExpoError): string | null =>
  typeof item.details?.error === 'string' ? item.details.error : null;

async function post(deps: PushDeps, url: string, body: unknown): Promise<Result<unknown>> {
  const headers: Record<string, string> = {
    accept: 'application/json',
    'content-type': 'application/json',
  };
  if (deps.accessToken) headers.authorization = `Bearer ${deps.accessToken}`;
  let res: Response;
  try {
    res = await deps.fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
    });
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name;
    return err(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network');
  }
  const reply = (await res.json().catch(() => null)) as { data?: unknown; errors?: unknown } | null;
  if (res.status === 429 || res.status >= 500) return err('provider_unavailable');
  if (res.status === 401 || res.status === 403) {
    deps.log('error', 'push_provider_config', { status: res.status });
    return err('provider_config');
  }
  if (!res.ok || reply === null || reply.data === undefined) {
    const errors: unknown[] = Array.isArray(reply?.errors) ? reply.errors : [];
    const badToken = errors.some(
      (e) => typeof e === 'object' && e !== null && errorCode(e as ExpoError) === DEAD,
    );
    deps.log('warn', 'push_provider_refused', { status: res.status, bad_token: badToken });
    return err(badToken ? 'provider_bad_token' : 'provider_refused');
  }
  return ok(reply.data);
}

export function makeAdapter(deps: PushDeps): PushAdapter {
  const call = deps.service;
  return {
    now: () => Date.now(),
    startRun: () => callRpc<number>(call, 'job_start', { job: 'send-push' }),
    finishRun: async (runId, status, stats, error) => {
      const done = await callRpc<null>(call, 'job_finish', {
        run_id: runId,
        status,
        stats,
        error: error ?? null,
      });
      if (!done.ok) deps.log('error', 'run_not_recorded', { run_id: runId, code: done.code });
      return done.ok ? ok(null) : done;
    },
    receiptsDue: async () => {
      const ids = await callRpc<string[] | null>(call, 'push_receipts_due', {});
      return ids.ok ? ok(ids.value ?? []) : ids;
    },
    getReceipts: async (ids) => {
      const data = await post(deps, EXPO_RECEIPTS_URL, { ids });
      if (!data.ok) return data;
      if (typeof data.value !== 'object' || data.value === null) return err('provider_refused');
      const byId = data.value as Record<string, ExpoError | undefined>;
      const receipts: Receipt[] = [];
      for (const id of ids) {
        const item = Object.hasOwn(byId, id) ? byId[id] : undefined;
        if (!item) continue;
        receipts.push({
          ticket_id: id,
          status: item.status === 'ok' ? 'ok' : 'error',
          error: item.status === 'ok' ? null : errorCode(item),
        });
      }
      const failed = receipts.filter((r) => r.status === 'error');
      if (failed.length > 0) {
        deps.log('warn', 'push_receipt_errors', { count: failed.length, codes: codes(failed) });
      }
      return ok(receipts);
    },
    recordReceipts: (receipts) => callRpc<number>(call, 'record_receipts', { receipts }),
    claim: async () => {
      const rows = await callRpc<PushJob[] | null>(call, 'push_claim', {});
      return rows.ok ? ok(rows.value ?? []) : rows;
    },
    send: async (messages: PushMessage[]) => {
      const data = await post(deps, EXPO_SEND_URL, messages);
      if (!data.ok) return data;
      if (!Array.isArray(data.value)) {
        deps.log('warn', 'push_provider_refused', { reason: 'no_tickets' });
        return err('provider_refused');
      }
      if (data.value.length !== messages.length) {
        // Expo may have sent them: the handler doesn't send them again.
        deps.log('warn', 'push_provider_mismatch', { reason: 'ticket_count' });
        return err('provider_mismatch');
      }
      const tickets: Ticket[] = (data.value as ExpoError[]).map((item) =>
        item.status === 'ok' && typeof item.id === 'string'
          ? { ok: true, id: item.id }
          : { ok: false, error: errorCode(item) },
      );
      const failed = tickets.filter((t): t is { ok: false; error: string | null } => !t.ok);
      if (failed.length > 0) {
        deps.log('warn', 'push_ticket_errors', { count: failed.length, codes: codes(failed) });
      }
      // Expo can't reach FCM or APNs with this project's keys: a person must fix them.
      const refused = failed.filter((t) => t.error === 'InvalidCredentials');
      if (refused.length > 0) {
        deps.log('error', 'push_provider_config', {
          count: refused.length,
          codes: codes(refused),
        });
      }
      return ok(tickets);
    },
    done: (report) => callRpc<number>(call, 'push_done', { report }),
  };
}

/** Distinct error codes, for a log line. */
function codes(items: Array<{ error: string | null }>): string[] {
  return [...new Set(items.map((i) => i.error ?? 'unknown'))].sort();
}
