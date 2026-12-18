// One moderation case (K88): what was reported, the reports with their
// reasons and notes, every past action on the subject, and the decision.
// Every action needs a note; a suspension also needs one of a few fixed
// lengths. Deciding an open case closes it on the server and drops it from
// the queue here at once.
import type { Client } from '@kv/kernel';
import { errorText, formatDate, t, term, type TermRef } from '@kv/localization';
import { Button, Card, Chip, Input, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import {
  act,
  getCase,
  MAX_ACTION_NOTE,
  SUSPEND_DAYS,
  type CaseDetail,
  type ModerationAction,
} from '../index';
import { Evidence } from './Evidence';
import { markDecided, Problem } from './ReviewQueue';

const ACTIONS: ModerationAction[] = ['hide', 'restore', 'warn', 'suspend', 'dismiss'];
const LOGGED = [...ACTIONS, 'remove_member'] as const;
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

const when = (iso: string) => formatDate(new Date(iso), 'dateTime');

function Heading({ text }: { text: string }) {
  return (
    <Text variant="title" accessibilityRole="header">
      {text}
    </Text>
  );
}

/** One report or one past action: what, the note, and when. */
function LogCard({ title, note, at }: { title: string; note: string | null; at: string }) {
  return (
    <Card className="gap-1">
      <Text variant="label">{title}</Text>
      {note ? <Text>{note}</Text> : null}
      <Text variant="caption" tone="muted">
        {when(at)}
      </Text>
    </Card>
  );
}

type DecideProps = { detail: CaseDetail; client: Client; onDone: () => void };

function Decide({ detail, client, onDone }: DecideProps) {
  const open = detail.state === 'open';
  const [action, setAction] = useState<ModerationAction | null>(null);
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
    const until =
      action === 'suspend' ? new Date(Date.now() + days * DAY_MS).toISOString() : undefined;
    const res = await act(
      client,
      { caseId: detail.caseId },
      action,
      trimmed,
      until ? { until } : {},
    );
    setBusy(false);
    if (!res.ok) {
      // Someone else closed it: the queue drops it all the same.
      if (res.code === 'already_decided') markDecided(detail.caseId);
      return setError(res.code);
    }
    markDecided(detail.caseId);
    onDone();
  };

  return (
    <Card>
      <Heading text={t('moderation.case.decide')} />
      <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup">
        {ACTIONS.filter((a) => open || a !== 'dismiss').map((a) => (
          <Chip
            key={a}
            role="radio"
            label={term(`moderation.actionNames.${a}`)}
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
          {error === 'already_decided' ? t('moderation.case.alreadyDecided') : errorText(error)}
        </Text>
      ) : null}
      {action ? (
        <Button
          label={term('moderation.case.apply')}
          accessibilityLabel={t('moderation.case.applyAction', {
            action: t(`moderation.actionNames.${action}`),
          })}
          variant={action === 'dismiss' || action === 'restore' ? 'primary' : 'destructive'}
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
};

export function CaseView({ client, caseId, onDone, onOpenActor }: CaseViewProps) {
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
  if (state.kind === 'error') {
    const retry = () => {
      setState({ kind: 'loading' });
      setAttempt((a) => a + 1);
    };
    return (
      <Problem code={state.code} onRetry={retry} forbidden={term('moderation.case.forbidden')} />
    );
  }

  const { detail } = state;
  return (
    <View className="gap-4">
      <Text variant="label">{t(`moderation.subjects.${detail.subjectType}`)}</Text>
      <Text tone="muted">{t('moderation.case.opened', { date: when(detail.openedAt) })}</Text>
      {detail.state !== 'open' ? <Text tone="muted">{t('moderation.case.closed')}</Text> : null}
      <Heading text={t('moderation.case.evidence')} />
      <Evidence
        subjectType={detail.subjectType}
        snapshot={detail.evidence[0]?.snapshot ?? null}
        onOpenActor={onOpenActor}
      />
      <Heading text={t('moderation.case.reports')} />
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
          note={a.note}
          at={a.createdAt}
        />
      ))}
      <Decide detail={detail} client={client} onDone={onDone} />
    </View>
  );
}
