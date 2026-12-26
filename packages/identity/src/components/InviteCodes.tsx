// Invite codes (K90): make a batch, see the new codes once (the database keeps
// only their hashes), share or copy them, and list every code with its uses,
// who used it and a way to cancel it (InviteCodeRow).
import { useRequestGate, type Client } from '@kv/kernel';
import { errorText, t, term, type TermRef } from '@kv/localization';
import { Button, Card, EmptyState, ErrorState, Input, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Share, View } from 'react-native';

import {
  getInviteDefaultDays,
  INVITE_LIMITS,
  listInviteCodes,
  parseInviteForm,
  type InviteCode,
  type InviteField,
  type InviteForm,
} from '../admin';
import { createInviteCodes } from '../invite';
import { InviteCodeRow } from './InviteCodeRow';

type List =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | { kind: 'ready'; items: InviteCode[]; next: number | null; more: boolean };

// The answer to "make codes" got lost, so the server may have made them.
const LOST_ANSWER = ['network', 'timeout', 'unknown'];

const FIELDS: readonly InviteField[] = ['count', 'uses', 'days'];

const FIELD_MAX: Record<InviteField, number> = {
  count: INVITE_LIMITS.count,
  uses: INVITE_LIMITS.uses,
  days: INVITE_LIMITS.days,
};

/** Asked before codes that weren't shared go off the screen for good. */
function KeepOrLose(props: { text: string; yes: TermRef; onYes: () => void; onKeep: () => void }) {
  return (
    <View className="gap-2">
      <Text accessibilityLiveRegion="polite">{props.text}</Text>
      <View className="flex-row flex-wrap gap-2">
        <Button variant="destructive" label={props.yes} onPress={props.onYes} />
        <Button
          variant="secondary"
          label={term('screens.admin.codes.replaceNo')}
          onPress={props.onKeep}
        />
      </View>
    </View>
  );
}

export function InviteCodes({ client }: { client: Client }) {
  const gate = useRequestGate();
  // `days` is null until the admin types in it: the server's default shows.
  const [form, setForm] = useState<Omit<InviteForm, 'days'> & { days: string | null }>({
    count: '1',
    uses: '1',
    days: null,
  });
  const [defaultDays, setDefaultDays] = useState<string | null>(null);
  const [bad, setBad] = useState<InviteField[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The question on screen before unshared codes go away.
  const [asking, setAsking] = useState<'replace' | 'hide' | null>(null);
  const [fresh, setFresh] = useState<string[]>([]);
  // The batch that was shared: `fresh` itself, not an older one.
  const [shared, setShared] = useState<string[] | null>(null);
  const [list, setList] = useState<List>({ kind: 'loading' });
  const [moreError, setMoreError] = useState<string | null>(null);
  // Codes cancelled here, by id. A cancel is for good, so it holds over a list
  // that was read before it.
  const [cancelled, setCancelled] = useState<Record<number, string>>({});
  const [attempt, setAttempt] = useState(0);
  // Set at the press, before the screen draws again, so a double tap sends once.
  const sending = useRef(false);

  const days = form.days ?? defaultDays;
  const unshared = fresh.length > 0 && shared !== fresh;

  useEffect(() => {
    void gate.latest(
      'list',
      () => Promise.all([listInviteCodes(client), getInviteDefaultDays(client)]),
      ([codes, defaults]) => {
        setMoreError(null);
        if (defaults.ok) setDefaultDays(defaults.value);
        if (!codes.ok) return setList({ kind: 'error', code: codes.code });
        if (!defaults.ok) return setList({ kind: 'error', code: defaults.code });
        setList({ kind: 'ready', items: codes.value.items, next: codes.value.next, more: false });
      },
    );
  }, [gate, client, attempt]);

  const reload = () => setAttempt((a) => a + 1);

  const make = async (replace = false) => {
    if (sending.current || days === null) return;
    const parsed = parseInviteForm({ ...form, days });
    if (!parsed.ok) {
      setAsking(null);
      setBad(parsed.fields);
      return;
    }
    setBad([]);
    if (unshared && !replace) {
      setAsking('replace');
      return;
    }
    sending.current = true;
    setAsking(null);
    setBusy(true);
    setError(null);
    const { count, maxUses, expiresAt } = parsed.value;
    const res = await createInviteCodes(
      client,
      count,
      expiresAt ? { maxUses, expiresAt } : { maxUses },
    );
    sending.current = false;
    setBusy(false);
    if (res.ok) {
      setFresh(res.value);
      setAsking(null);
    } else setError(res.code);
    if (res.ok || LOST_ANSWER.includes(res.code)) reload();
  };

  const share = async () => {
    try {
      const res = await Share.share({ message: fresh.join('\n') });
      // Android answers "shared" as soon as the sheet opens, even when nothing is sent.
      if (Platform.OS !== 'android' && res.action !== Share.dismissedAction) {
        setShared(fresh);
        setAsking(null);
      }
    } catch {
      // Nothing to share with here: the codes can still be selected and copied.
    }
  };

  const hide = () => {
    setFresh([]);
    setAsking(null);
  };

  const more = async () => {
    if (list.kind !== 'ready' || list.next === null) return;
    const from = list.next;
    setList({ ...list, more: true });
    setMoreError(null);
    await gate.latest(
      'more',
      () => listInviteCodes(client, from),
      (res) => {
        if (!res.ok) setMoreError(res.code);
        // A list read again meanwhile starts over: this page may not follow it.
        setList((s) =>
          s.kind !== 'ready' || s.next !== from
            ? s
            : res.ok
              ? { ...s, items: [...s.items, ...res.value.items], next: res.value.next, more: false }
              : { ...s, more: false },
        );
      },
    );
  };

  const field = (name: InviteField) => (
    <Input
      key={name}
      label={term(`screens.admin.codes.${name}`)}
      value={(name === 'days' ? days : form[name]) ?? ''}
      onChangeText={(value) => setForm((f) => ({ ...f, [name]: value }))}
      keyboardType="number-pad"
      editable={!busy}
      error={
        bad.includes(name)
          ? term(`screens.admin.codes.errors.${name}`, { max: FIELD_MAX[name] })
          : undefined
      }
    />
  );

  return (
    <Card>
      <Text variant="title" accessibilityRole="header">
        {t('screens.admin.codes.title')}
      </Text>
      {FIELDS.map(field)}
      {error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(error)}
        </Text>
      ) : null}
      {error && LOST_ANSWER.includes(error) ? (
        <Text>{t('screens.admin.codes.lostAnswer')}</Text>
      ) : null}
      {asking === 'replace' ? (
        <KeepOrLose
          text={t('screens.admin.codes.replaceConfirm')}
          yes={term('screens.admin.codes.replaceYes')}
          onYes={() => void make(true)}
          onKeep={() => setAsking(null)}
        />
      ) : (
        <Button
          label={term('screens.admin.codes.create')}
          disabled={busy || days === null}
          onPress={() => void make()}
        />
      )}

      {fresh.length > 0 ? (
        <View className="rounded-row bg-accent-soft dark:bg-accent-soft-dark gap-2 p-3">
          <Text variant="label" accessibilityRole="header">
            {t('screens.admin.codes.newTitle')}
          </Text>
          <Text>{t('screens.admin.codes.newNote')}</Text>
          {fresh.map((code) => (
            <Text key={code} variant="title" selectable>
              {code}
            </Text>
          ))}
          <Button
            variant="secondary"
            label={term('screens.admin.codes.share')}
            onPress={() => void share()}
          />
          {asking === 'hide' ? (
            <KeepOrLose
              text={t('screens.admin.codes.hideConfirm')}
              yes={term('screens.admin.codes.hideYes')}
              onYes={hide}
              onKeep={() => setAsking(null)}
            />
          ) : (
            <Button
              variant="ghost"
              label={term('screens.admin.codes.hide')}
              onPress={() => (unshared ? setAsking('hide') : hide())}
            />
          )}
        </View>
      ) : null}

      <Text variant="label" accessibilityRole="header">
        {t('screens.admin.codes.listTitle')}
      </Text>
      {list.kind === 'loading' ? <ActivityIndicator accessibilityLabel={t('app.loading')} /> : null}
      {list.kind === 'error' ? (
        <ErrorState
          inline
          title={errorText(list.code)}
          retryLabel={term('app.error.retry')}
          onRetry={() => {
            setList({ kind: 'loading' });
            reload();
          }}
        />
      ) : null}
      {list.kind === 'ready' && list.items.length === 0 ? (
        <EmptyState title={term('screens.admin.codes.empty')} />
      ) : null}
      {list.kind === 'ready'
        ? list.items.map((code) => (
            <InviteCodeRow
              key={code.id}
              client={client}
              code={{ ...code, cancelledAt: code.cancelledAt ?? cancelled[code.id] ?? null }}
              onCancelled={(id) => setCancelled((c) => ({ ...c, [id]: new Date().toISOString() }))}
              onStale={reload}
            />
          ))
        : null}
      {moreError ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(moreError)}
        </Text>
      ) : null}
      {list.kind === 'ready' && list.next !== null ? (
        <Button
          variant="secondary"
          label={term('screens.admin.codes.more')}
          disabled={list.more}
          onPress={() => void more()}
        />
      ) : null}
    </Card>
  );
}
