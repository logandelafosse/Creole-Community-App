// Outside calls for health-watch: the alert and job RPCs, ntfy and Sentry.
//
// ntfy (docs.ntfy.sh/publish): a JSON post to the server's root, so the topic,
// which works as the password, is in no address. KV_NTFY_TOKEN is optional: the
// public server counts messages without one by the sender's IP address, which
// hosted functions share with other projects.
// Sentry: an event as an envelope, and a cron check-in that also creates the
// monitor. Both addresses come from the DSN (docs.sentry.io, Crons over HTTP).

import { callRpc, type RpcCall } from '../_shared/db.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import type { Alert, HealthWatchAdapter } from './handler.ts';

export const TIMEOUT_MS = 10_000;
export const MONITOR = 'health-watch';
const NTFY_SERVER = 'https://ntfy.sh';
const PAGES = 'https://github.com/logandelafosse/Creole-Community-App/blob/main/';

export interface WatchDeps {
  /** RPCs with the service key. */
  service: RpcCall;
  /** KV_ENVIRONMENT: dev or prod. */
  environment: string | undefined;
  /** KV_NTFY_TOPIC; unset means no phone alerts. */
  ntfyTopic: string | undefined;
  /** KV_NTFY_TOKEN; optional. */
  ntfyToken: string | undefined;
  /** KV_SENTRY_DSN; unset means no mail and no check-ins. */
  sentryDsn: string | undefined;
  fetch: typeof fetch;
  now: () => Date;
  log: Logger;
}

export interface Dsn {
  origin: string;
  project: string;
  publicKey: string;
}

/** https://<public key>@<host>/<project id> */
export function parseDsn(dsn: string): Dsn | null {
  const m = /^https:\/\/([0-9a-f]+)@([a-z0-9.-]+)\/(\d+)$/i.exec(dsn.trim());
  return m?.[1] && m[2] && m[3]
    ? { publicKey: m[1], origin: `https://${m[2]}`, project: m[3] }
    : null;
}

export function makeAdapter(deps: WatchDeps): HealthWatchAdapter {
  const environment = deps.environment?.trim() || 'unknown';
  const topic = deps.ntfyTopic?.trim();
  const dsnText = deps.sentryDsn?.trim();
  const dsn = dsnText ? parseDsn(dsnText) : null;

  const post = async (
    channel: string,
    url: string,
    headers: Record<string, string>,
    body: string,
  ): Promise<Result<null>> => {
    let code: string;
    try {
      const res = await deps.fetch(url, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await res.body?.cancel();
      if (res.ok) return ok(null);
      code = `http_${res.status}`;
    } catch (e) {
      const name = (e as { name?: unknown } | null)?.name;
      code = name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network';
    }
    deps.log('error', 'alert_not_sent', { channel, code });
    return err(code);
  };

  return {
    environment,
    phoneOn: Boolean(topic),
    // A DSN that can't be read counts as on, so every run fails instead of looking off.
    mailOn: Boolean(dsnText),
    now: deps.now,
    startRun: () => callRpc<number>(deps.service, 'job_start', { job: 'health-watch' }),
    alerts: async () => {
      const rows = await callRpc<Alert[] | null>(deps.service, 'health_alerts');
      return rows.ok ? ok(rows.value ?? []) : rows;
    },
    mark: (alerts) =>
      callRpc<number>(deps.service, 'mark_alerts', {
        sent: alerts.map(({ check_key, change, level, opened_at }) => ({
          check_key,
          change,
          level,
          opened_at,
        })),
      }),
    sendPhone: (m) =>
      post(
        'ntfy',
        NTFY_SERVER,
        {
          'content-type': 'application/json',
          ...(deps.ntfyToken ? { authorization: `Bearer ${deps.ntfyToken}` } : {}),
        },
        JSON.stringify({
          topic,
          title: m.title,
          message: m.body,
          priority: m.urgent ? 5 : 2,
          click: `${PAGES}${m.page}`,
        }),
      ),
    sendMail: (m) => {
      if (!dsn) return Promise.resolve(err('bad_dsn'));
      const event_id = crypto.randomUUID().replaceAll('-', '');
      const sent_at = deps.now().toISOString();
      const event = {
        event_id,
        timestamp: sent_at,
        platform: 'other',
        logger: 'health-watch',
        level: m.alert.level === 'page' ? 'fatal' : 'error',
        environment,
        message: m.title,
        fingerprint: ['health-watch', environment, m.key],
        tags: { check: m.alert.check_key, alert_level: m.alert.level, code: m.alert.detail },
        extra: {
          observed: m.alert.observed,
          items: m.alert.items,
          runbook: `${PAGES}${m.alert.runbook}`,
        },
      };
      return post(
        'sentry',
        `${dsn.origin}/api/${dsn.project}/envelope/`,
        {
          'content-type': 'application/x-sentry-envelope',
          'x-sentry-auth': `Sentry sentry_version=7, sentry_client=nouzot-health-watch/1.0, sentry_key=${dsn.publicKey}`,
        },
        [{ event_id, sent_at }, { type: 'event' }, event].map((x) => JSON.stringify(x)).join('\n'),
      );
    },
    checkIn: (status) => {
      if (!dsn) return Promise.resolve(err('bad_dsn'));
      return post(
        'sentry_cron',
        `${dsn.origin}/api/${dsn.project}/cron/${MONITOR}/${dsn.publicKey}/?environment=${encodeURIComponent(environment)}`,
        { 'content-type': 'application/json' },
        // Alerts when no run checks in for about 10 minutes (plan 3.6).
        JSON.stringify({
          status,
          monitor_config: {
            schedule: { type: 'interval', value: 5, unit: 'minute' },
            checkin_margin: 5,
            max_runtime: 5,
            failure_issue_threshold: 1,
            recovery_threshold: 1,
          },
        }),
      );
    },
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
