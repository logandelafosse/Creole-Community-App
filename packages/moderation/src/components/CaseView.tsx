// One moderation case (K88): what was reported, the reports with their
// reasons and notes, every past action on the subject, and the decision.
// Every action needs a note; a suspension also needs one of a few fixed
// lengths. Deciding an open case closes it on the server and drops it from
// the queue here at once. A case about something held closes only when that is
// published or hidden: dismiss isn't offered, and after a warning or a
// suspension the case stays on screen. In a group's queue (K89) an organizer may hide,
// restore and dismiss; a global moderator may also reopen a closed case,
// which stays on screen, open again. Each past action says whether a group
// organizer or a moderator took it. A post, comment or event held before it was
// published shows its newest text, which is what Publish (a restore) puts up;
// the server refuses it when the author changed the text after this read.
import type { Client } from '@kv/kernel';
import { errorText, formatDate, t, term, type TermRef } from '@kv/localization';
import { Button, Card, Chip, Input, Text } from '@kv/ui/native';
import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, View } from 'react-native';

import {
  act,
  getCase,
  GROUP_ACTIONS,
  MAX_ACTION_NOTE,
  SUSPEND_DAYS,
  type CaseDetail,
  type ModerationAction,
  type Scope,
} from '../index';
import { Evidence } from './Evidence';
import { markDecided, markReopened, Problem } from './ReviewQueue';

const ACTIONS: ModerationAction[] = ['hide', 'restore', 'warn', 'suspend', 'dismiss', 'reopen'];
const LOGGED = [...ACTIONS, 'remove_member', 'end_suspension', 'remove_manager'] as const;
type Logged = (typeof LOGGED)[number];
const actionName = (a: string): Logged | 'other' =>
  (LOGGED as readonly string[]).includes(a) ? (a as Logged) : 'other';
const DAY_MS = 24 * 3600 * 1000;
const DAY_LABELS: Record<(typeof SUSPEND_DAYS)[number], TermRef> = {
  1: term('moderation.case.days1'),
  3: term('moderation.case.days3'),
  7: term('moderation.case.days7'),
  30: term('moderation.case.days30'),
};

const daysFromNow = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();
const when = (iso: string) => formatDate(new Date(iso), 'dateTime');

function Heading({ text }: { text: string }) {
  return (
    <Text variant="title" accessibilityRole="header">
      {text}
    </Text>
  );
}

type LogCardProps = { title: string; note: string | null; at: string; by?: string };

/** One report or one past action: what, who (for an action), the note, and when. */
function LogCard({ title, note, at, by }: LogCardProps) {
  return (
    <Card className="gap-1">
      <Text variant="label">{title}</Text>
      {by ? (
        <Text variant="caption" tone="muted">
          {by}
        </Text>
      ) : null}
      {note ? <Text>{note}</Text> : null}
      <Text variant="caption" tone="muted">
        {when(at)}
      </Text>
    </Card>
  );
}

type Shot = CaseDetail['evidence'][number];

/** The newest evidence, when it is of content held before it was published. */
function heldEvidence(detail: CaseDetail): Shot | null {
  const last = detail.evidence[detail.evidence.length - 1];
  const snap = last?.snapshot;
  const held =
    typeof snap === 'object' && snap !== null && !Array.isArray(snap) && snap.state === 'held';
  return last && held ? last : null;
}

type DecideProps = {
  detail: CaseDetail;
  client: Client;
  scope: Scope['kind'];
  onDone: () => void;
  /** Reads the case again after an action that leaves it open. */
  onReload: () => void;
  /** Reads it again in place, keeping the note being written. */
  onRefresh: () => void;
};

/**
 * What this screen offers: an organizer's three, or all; dismiss when open and nothing
 * waits to be published, reopen when closed.
 */
function offered(scope: Scope['kind'], { state, waiting }: CaseDetail): ModerationAction[] {
  const open = state === 'open';
  const all = scope === 'group' ? GROUP_ACTIONS : ACTIONS;
  return all.filter((a) => (a === 'dismiss' ? open && !waiting : a === 'reopen' ? !open : true));
}

function Decide({ detail, client, scope, onDone, onReload, onRefresh }: DecideProps) {
  const open = detail.state === 'open';
  const held = heldEvidence(detail);
  const nameOf = (a: ModerationAction) =>
    detail.waiting && a === 'restore'
      ? ('moderation.case.publish' as const)
      : (`moderation.actionNames.${a}` as const);
  const actions = offered(scope, detail);
  const [chosen, setAction] = useState<ModerationAction | null>(null);
  // A refresh in place can take the chosen action away.
  const action = chosen && actions.includes(chosen) ? chosen : null;
  const [days, setDays] = useState<(typeof SUSPEND_DAYS)[number]>(SUSPEND_DAYS[0]);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<'required' | 'too_long' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = async () => {
    if (!action) return;
    const trimmed = note.trim();
    if (!trimmed) return setNoteError('required');
    if (Array.from(trimmed).length > MAX_ACTION_NOTE) return setNoteError('too_long');
    setNoteError(null);
    setBusy(true);
    setError(null);
    const until = action === 'suspend' ? daysFromNow(days) : undefined;
    const res = await act(client, { caseId: detail.caseId }, action, trimmed, {
      ...(until ? { until } : {}),
      ...(held ? { seen: held.takenAt } : {}),
    });
    setBusy(false);
    if (!res.ok) {
      // Someone else closed it: the queue drops it all the same.
      if (res.code === 'already_decided') markDecided(detail.caseId);
      // The server refuses a reopen, and a restore from a closed case, while a
      // newer case on the subject is open.
      const newer = action === 'reopen' ? 'invalid' : open ? null : 'conflict';
      return setError(res.code === newer ? 'newer_open' : res.code);
    }
    if (action === 'reopen') {
      markReopened(detail.caseId);
      return onReload();
    }
    if (detail.waiting && (action === 'warn' || action === 'suspend')) return onReload();
    markDecided(detail.caseId);
    onDone();
  };

  return (
    <Card>
      <Heading text={t('moderation.case.decide')} />
      <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup">
        {actions.map((a) => (
          <Chip
            key={a}
            role="radio"
            label={term(nameOf(a))}
            selected={action === a}
            disabled={busy}
            onPress={() => setAction(a)}
          />
        ))}
      </View>
      {action === 'suspend' ? (
        <View className="gap-2">
          <Text variant="label">{t('moderation.case.suspendFor')}</Text>
          <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup">
            {SUSPEND_DAYS.map((d) => (
              <Chip
                key={d}
                role="radio"
                label={DAY_LABELS[d]}
                selected={days === d}
                disabled={busy}
                onPress={() => setDays(d)}
              />
            ))}
          </View>
        </View>
      ) : null}
      <Input
        label={term('moderation.case.note')}
        value={note}
        onChangeText={setNote}
        multiline
        editable={!busy}
        error={
          noteError === 'required'
            ? term('moderation.case.noteRequired')
            : noteError === 'too_long'
              ? term('moderation.case.noteTooLong', { max: MAX_ACTION_NOTE })
              : undefined
        }
      />
      {error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {error === 'already_decided'
            ? t('moderation.case.alreadyDecided')
            : error === 'newer_open'
              ? t('moderation.case.newerOpen')
              : error === 'conflict'
                ? t('moderation.case.changed')
                : errorText(error)}
        </Text>
      ) : null}
      {error === 'conflict' ? (
        <Button
          variant="secondary"
          label={term('moderation.case.showLatest')}
          onPress={() => {
            setError(null);
            onRefresh();
          }}
          className="self-start"
        />
      ) : null}
      {action ? (
        <Button
          label={term('moderation.case.apply')}
          accessibilityLabel={t('moderation.case.applyAction', {
            action: t(nameOf(action)),
          })}
          variant={
            action === 'dismiss' || action === 'restore' || action === 'reopen'
              ? 'primary'
              : 'destructive'
          }
          disabled={busy}
          onPress={() => void apply()}
        />
      ) : null}
    </Card>
  );
}

type State =
  { kind: 'loading' } | { kind: 'error'; code: string } | { kind: 'ready'; detail: CaseDetail };

export type CaseViewProps = {
  client: Client | null;
  caseId: string;
  /** After a decision: the route goes back to the queue. */
  onDone: () => void;
  onOpenActor: (actorId: string) => void;
  /** The queue it was opened from: a group's offers an organizer's actions only. */
  scope?: Scope['kind'];
  /** Draws the photos a snapshot names; without it only their number shows. */
  renderPhotos?: (ids: string[]) => ReactNode;
};

export function CaseView({
  client,
  caseId,
  onDone,
  onOpenActor,
  scope = 'global',
  renderPhotos,
}: CaseViewProps) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void getCase(client, caseId).then((res) => {
      if (live)
        setState(res.ok ? { kind: 'ready', detail: res.value } : { kind: 'error', code: res.code });
    });
    return () => {
      live = false;
    };
  }, [client, caseId, attempt]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;
  if (state.kind === 'loading') return <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  const reload = () => {
    setState({ kind: 'loading' });
    setAttempt((a) => a + 1);
  };
  if (state.kind === 'error') {
    const retry = reload;
    return (
      <Problem code={state.code} onRetry={retry} forbidden={term('moderation.case.forbidden')} />
    );
  }

  const { detail } = state;
  const held = heldEvidence(detail);
  const waiting = held !== null && detail.waiting;
  const reported = detail.reports.length > 0;
  return (
    <View className="gap-4">
      <Text variant="label">{t(`moderation.subjects.${detail.subjectType}`)}</Text>
      <Text tone="muted">{t('moderation.case.opened', { date: when(detail.openedAt) })}</Text>
      {detail.state !== 'open' ? <Text tone="muted">{t('moderation.case.closed')}</Text> : null}
      {detail.scope.kind === 'group' && scope !== 'group' ? (
        <Text tone="muted">{t('moderation.case.inGroup')}</Text>
      ) : null}
      {held && (waiting || held !== detail.evidence[0]) ? (
        <>
          <Heading text={t(waiting ? 'moderation.case.held' : 'moderation.case.latest')} />
          {waiting ? <Text tone="muted">{t('moderation.case.heldWhy')}</Text> : null}
          <Evidence
            subjectType={detail.subjectType}
            snapshot={held.snapshot}
            onOpenActor={onOpenActor}
            renderPhotos={renderPhotos}
          />
        </>
      ) : null}
      {!waiting || (reported && held !== detail.evidence[0]) ? (
        <>
          <Heading
            text={t(reported ? 'moderation.case.evidence' : 'moderation.case.firstEvidence')}
          />
          <Evidence
            subjectType={detail.subjectType}
            snapshot={detail.evidence[0]?.snapshot ?? null}
            onOpenActor={onOpenActor}
            renderPhotos={renderPhotos}
          />
        </>
      ) : null}
      <Heading text={t('moderation.case.reports')} />
      {reported ? null : <Text tone="muted">{t('moderation.case.noReports')}</Text>}
      {detail.reports.map((r, i) => (
        <LogCard
          key={`${r.createdAt}-${i}`}
          title={t(`moderation.reasons.${r.reason}`)}
          note={r.note}
          at={r.createdAt}
        />
      ))}
      <Heading text={t('moderation.case.actions')} />
      {detail.actions.length === 0 ? (
        <Text tone="muted">{t('moderation.case.noActions')}</Text>
      ) : null}
      {detail.actions.map((a) => (
        <LogCard
          key={a.actionId}
          title={t(`moderation.actionNames.${actionName(a.action)}`)}
          by={t(
            a.scopeKind === 'group' ? 'moderation.case.byOrganizer' : 'moderation.case.byModerator',
          )}
          note={a.note}
          at={a.createdAt}
        />
      ))}
      <Decide
        detail={detail}
        client={client}
        scope={scope}
        onDone={onDone}
        onReload={reload}
        onRefresh={() => setAttempt((a) => a + 1)}
      />
    </View>
  );
}
