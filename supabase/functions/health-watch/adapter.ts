// Outside calls for health-watch: the alert and job RPCs, ntfy and Sentry.
//
// ntfy (docs.ntfy.sh/publish): a JSON post to the server's root, so the topic,
// which works as the password, is in no address. KV_NTFY_TOKEN is optional: the
// public server counts messages without one by the sender's IP address, which
// hosted functions share with other projects.
// Sentry: an event and the numbers, each as an envelope (_shared/sentry.ts), and a cron
// check-in that also creates the monitor. Every address comes from the DSN
// (docs.sentry.io, Crons over HTTP).

import { callRpc, type RpcCall } from '../_shared/db.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import {
  envelope,
  envelopeHeaders,
  envelopeUrl,
  metricsEnvelope,
  parseDsn,
} from '../_shared/sentry.ts';
import type { Alert, GoalDay, HealthWatchAdapter } from './handler.ts';

export const TIMEOUT_MS = 10_000;
/** For the numbers as a whole: take the days, send, give back. */
export const NUMBERS_MS = 12_000;
export const MONITOR = 'health-watch';
const CLIENT = 'nouzot-health-watch';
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
  /** KV_SENTRY_DSN; unset means no mail, no check-ins and no numbers. */
  sentryDsn: string | undefined;
  fetch: typeof fetch;
  now: () => Date;
  log: Logger;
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
    event = 'alert_not_sent',
  ): Promise<Result<null>> => {
    let code: string;
    try {
      const res = await deps.fetch(url, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      // The answer's text is not needed, and trouble dropping it is not a failed send.
      await res.body?.cancel().catch(() => {});
      if (res.ok) return ok(null);
      code = `http_${res.status}`;
    } catch (e) {
      const name = (e as { name?: unknown } | null)?.name;
      code = name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network';
    }
    deps.log('error', event, { channel, code });
    return err(code);
  };

  return {
    environment,
    phoneOn: Boolean(topic),
    // A DSN that can't be read counts as on, so every run fails instead of looking off.
    mailOn: Boolean(dsnText),
    now: deps.now,
    numbersMs: NUMBERS_MS,
    startRun: () => callRpc<number>(deps.service, 'job_start', { job: 'health-watch' }),
    alerts: async () => {
      const rows = await callRpc<Alert[] | null>(deps.service, 'health_alerts');
      return rows.ok ? ok(rows.value ?? []) : rows;
    },
    mark: (taken) => callRpc<number>(deps.service, 'mark_alerts', { sent: taken }),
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
        envelopeUrl(dsn),
        envelopeHeaders(dsn, CLIENT),
        envelope({ event_id, sent_at }, { type: 'event' }, event),
      );
    },
    checkIn: (status) => {
      if (!dsn) return Promise.resolve(err('bad_dsn'));
      return post(
        'sentry_cron',
        `${dsn.origin}/api/${dsn.project}/cron/${MONITOR}/${dsn.publicKey}/`,
        { 'content-type': 'application/json' },
        // Alerts when no run checks in for about 10 minutes (plan 3.6).
        // With a JSON body Sentry reads the environment from the body, not the address.
        JSON.stringify({
          status,
          environment,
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
    takeGoalDays: async () => {
      const rows = await callRpc<GoalDay[] | null>(deps.service, 'take_sli_days');
      if (!rows.ok) deps.log('error', 'goal_days_not_taken', { code: rows.code });
      return rows.ok ? ok(rows.value ?? []) : rows;
    },
    giveBackGoalDays: async (days) => {
      const back = await callRpc<number>(deps.service, 'give_back_sli_days', {
        days: days.map(({ day, sli }) => ({ day, sli })),
      });
      if (!back.ok) deps.log('error', 'goal_days_lost', { code: back.code, days: days.length });
      return back;
    },
    sendMetrics: async (metrics) => {
      if (!dsn) return err('bad_dsn');
      const { body, refused } = metricsEnvelope(metrics, environment, deps.now());
      if (refused > 0) deps.log('error', 'metrics_not_listed', { refused });
      if (body === null) return refused > 0 ? err('not_listed') : ok(null);
      const sent = await post(
        'sentry_metrics',
        envelopeUrl(dsn),
        envelopeHeaders(dsn, CLIENT),
        body,
        'metrics_not_sent',
      );
      return sent.ok && refused > 0 ? err('not_listed') : sent;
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
