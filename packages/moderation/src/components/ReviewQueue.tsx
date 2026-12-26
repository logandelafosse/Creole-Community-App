// A moderation queue (K88): open cases oldest first, each with how long it
// has waited. Cases over 24 hours are marked and counted in the header; the
// marker is all, nothing is automated. The global queue (moderators) holds
// every group's cases too; a group's queue (K89) is for its organizers. The
// server decides who may read it; anyone else sees a plain "not allowed".
import type { Client } from '@kv/kernel';
import { errorText, t, term, type TermRef } from '@kv/localization';
import { Badge, Button, EmptyState, ErrorState, ListRow, Text } from '@kv/ui/native';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { listQueue, OVERDUE_AFTER_SECONDS, type QueueItem, type Scope } from '../index';

// Cases decided in this session, so the queue drops them at once, before any
// reload (the server has closed them already).
const decided = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

export function markDecided(caseId: string): void {
  decided.add(caseId);
  version += 1;
  listeners.forEach((l) => l());
}

/** A case reopened here (K89): the queue lists it again on its next read. */
export function markReopened(caseId: string): void {
  if (decided.delete(caseId)) {
    version += 1;
    listeners.forEach((l) => l());
  }
}

export function isDecided(caseId: string): boolean {
  return decided.has(caseId);
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** "Waiting 3 h": how long a case has been open. */
function waitText(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (minutes < 60) return t('moderation.queue.waitMinutes', { n: minutes });
  if (hours < 24) return t('moderation.queue.waitHours', { n: hours });
  return days === 1
    ? t('moderation.queue.waitOneDay')
    : t('moderation.queue.waitDays', { n: days });
}

type ProblemProps = { code: string; onRetry: () => void; forbidden?: TermRef };

/** A refusal says the screen is for moderators and admins; anything else offers a retry. */
export function Problem({ code, onRetry, forbidden }: ProblemProps) {
  if (code === 'forbidden') {
    return <EmptyState title={forbidden ?? term('moderation.queue.notAllowed')} />;
  }
  return (
    <ErrorState title={errorText(code)} retryLabel={term('app.error.retry')} onRetry={onRetry} />
  );
}

const overdue = (item: QueueItem) => item.waitSeconds > OVERDUE_AFTER_SECONDS;

function QueueRow({ item, onOpen }: { item: QueueItem; onOpen: () => void }) {
  // A case no member reported: a check held or flagged the content.
  const reported = item.reportCount > 0;
  const reasons = reported
    ? item.reasons.map((r) => t(`moderation.reasons.${r}`)).join(', ')
    : t('moderation.queue.byCheck');
  const reports = reported ? t('moderation.queue.reportCount', { n: item.reportCount }) : null;
  const wait = waitText(item.waitSeconds);
  const late = overdue(item) ? t('moderation.queue.overdueBadge') : null;
  const subject = t(`moderation.subjects.${item.subjectType}`);
  return (
    <ListRow
      testID="queue-row"
      variant="card"
      title={subject}
      subtitle={reasons}
      accessibilityLabel={[subject, reasons, reports, wait, late].filter(Boolean).join(', ')}
      onPress={onOpen}
      trailing={
        <View className="items-end gap-1">
          <Text variant="caption" tone="muted">
            {wait}
          </Text>
          {reports ? (
            <Text variant="caption" tone="muted">
              {reports}
            </Text>
          ) : null}
          {late ? <Badge label={term('moderation.queue.overdueBadge')} /> : null}
        </View>
      }
    />
  );
}

type State =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | { kind: 'ready'; items: QueueItem[]; next: string | null; more: boolean; moreError?: string };

export type ReviewQueueProps = {
  client: Client | null;
  onOpenCase: (caseId: string) => void;
  /** Which queue: the global one by default, or one group's. */
  scope?: Scope;
};

const GLOBAL: Scope = { kind: 'global' };

export function ReviewQueue({ client, onOpenCase, scope = GLOBAL }: ReviewQueueProps) {
  const groupId = scope.kind === 'group' ? scope.id : null;
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useSyncExternalStore(subscribe, () => version);

  useEffect(() => {
    if (!client) return;
    let live = true;
    // A fresh read already leaves out what was decided before it.
    decided.clear();
    const where: Scope = groupId ? { kind: 'group', id: groupId } : GLOBAL;
    void listQueue(client, where).then((res) => {
      if (!live) return;
      setState(
        res.ok
          ? { kind: 'ready', items: res.value.items, next: res.value.next, more: false }
          : { kind: 'error', code: res.code },
      );
    });
    return () => {
      live = false;
    };
  }, [client, attempt, groupId]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;
  if (state.kind === 'loading') return <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  if (state.kind === 'error') {
    const retry = () => {
      setState({ kind: 'loading' });
      setAttempt((a) => a + 1);
    };
    const forbidden = groupId ? term('moderation.queue.notOrganizer') : undefined;
    return <Problem code={state.code} onRetry={retry} forbidden={forbidden} />;
  }

  const more = async () => {
    if (!state.next) return;
    setState({ ...state, more: true, moreError: undefined });
    const res = await listQueue(client, scope, state.next);
    setState((s) =>
      s.kind !== 'ready'
        ? s
        : res.ok
          ? { ...s, items: [...s.items, ...res.value.items], next: res.value.next, more: false }
          : { ...s, more: false, moreError: res.code },
    );
  };

  const items = state.items.filter((i) => !decided.has(i.caseId));
  const late = items.filter(overdue).length;
  // Oldest first: if the last case shown is overdue, unseen ones may be too.
  const last = items[items.length - 1];
  const plus = state.next !== null && last !== undefined && overdue(last);
  return (
    <View className="gap-3">
      <Text variant="label" accessibilityRole="header">
        {t(plus ? 'moderation.queue.overdueMore' : 'moderation.queue.overdue', { n: late })}
      </Text>
      {items.length === 0 ? <EmptyState title={term('moderation.queue.empty')} /> : null}
      {items.map((item) => (
        <QueueRow key={item.caseId} item={item} onOpen={() => onOpenCase(item.caseId)} />
      ))}
      {state.moreError ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(state.moreError)}
        </Text>
      ) : null}
      {state.next ? (
        <Button
          variant="secondary"
          label={term('moderation.queue.more')}
          disabled={state.more}
          onPress={() => void more()}
        />
      ) : null}
    </View>
  );
}
