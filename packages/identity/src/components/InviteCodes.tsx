// Invite codes (K90): make a batch, see the new codes once (the database keeps
// only their hashes), share or copy them, and list every code with its uses.
import type { Client } from '@kv/kernel';
import { errorText, formatDate, t, term } from '@kv/localization';
import { Button, Card, EmptyState, ErrorState, Input, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Share, View } from 'react-native';

import {
  INVITE_LIMITS,
  listInviteCodes,
  parseInviteForm,
  type InviteCode,
  type InviteField,
  type InviteForm,
} from '../admin';
import { createInviteCodes } from '../invite';

type List =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | { kind: 'ready'; items: InviteCode[]; next: number | null; more: boolean };

const FIELDS: readonly InviteField[] = ['count', 'uses', 'days'];

const FIELD_MAX: Record<InviteField, number> = {
  count: INVITE_LIMITS.count,
  uses: INVITE_LIMITS.uses,
  days: INVITE_LIMITS.days,
};

function CodeRow({ code }: { code: InviteCode }) {
  const expiry = code.expiresAt
    ? t(code.expired ? 'screens.admin.codes.expired' : 'screens.admin.codes.expires', {
        date: formatDate(new Date(code.expiresAt)),
      })
    : t('screens.admin.codes.noExpiry');
  return (
    <View testID="invite-code-row" className="rounded-row bg-muted dark:bg-muted-dark gap-1 p-3">
      <Text variant="label">{t('screens.admin.codes.row', { id: code.id })}</Text>
      <Text>{t('screens.admin.codes.usage', { uses: code.uses, max: code.maxUses })}</Text>
      <Text variant="caption" tone="muted">
        {expiry}
      </Text>
      <Text variant="caption" tone="muted">
        {t('screens.admin.codes.made', { date: formatDate(new Date(code.createdAt)) })}
      </Text>
    </View>
  );
}

export function InviteCodes({ client }: { client: Client }) {
  const [form, setForm] = useState<InviteForm>({ count: '1', uses: '1', days: '' });
  const [bad, setBad] = useState<InviteField[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string[]>([]);
  const [list, setList] = useState<List>({ kind: 'loading' });

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    void listInviteCodes(client).then((res) => {
      if (!live) return;
      setList(
        res.ok
          ? { kind: 'ready', items: res.value.items, next: res.value.next, more: false }
          : { kind: 'error', code: res.code },
      );
    });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  const make = async () => {
    const parsed = parseInviteForm(form);
    if (!parsed.ok) {
      setBad(parsed.fields);
      return;
    }
    setBad([]);
    setBusy(true);
    setError(null);
    const { count, maxUses, expiresAt } = parsed.value;
    const res = await createInviteCodes(
      client,
      count,
      expiresAt ? { maxUses, expiresAt } : { maxUses },
    );
    setBusy(false);
    if (!res.ok) return setError(res.code);
    setFresh(res.value);
    setAttempt((a) => a + 1);
  };

  const more = async () => {
    if (list.kind !== 'ready' || list.next === null) return;
    setList({ ...list, more: true });
    const res = await listInviteCodes(client, list.next);
    setList((s) =>
      s.kind !== 'ready'
        ? s
        : res.ok
          ? { ...s, items: [...s.items, ...res.value.items], next: res.value.next, more: false }
          : { ...s, more: false },
    );
  };

  const field = (name: InviteField) => (
    <Input
      key={name}
      label={term(`screens.admin.codes.${name}`)}
      value={form[name]}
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
      <Button
        label={term('screens.admin.codes.create')}
        disabled={busy}
        onPress={() => void make()}
      />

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
            onPress={() => void Share.share({ message: fresh.join('\n') }).catch(() => undefined)}
          />
          <Button
            variant="ghost"
            label={term('screens.admin.codes.hide')}
            onPress={() => setFresh([])}
          />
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
            setAttempt((a) => a + 1);
          }}
        />
      ) : null}
      {list.kind === 'ready' && list.items.length === 0 ? (
        <EmptyState title={term('screens.admin.codes.empty')} />
      ) : null}
      {list.kind === 'ready'
        ? list.items.map((code) => <CodeRow key={code.id} code={code} />)
        : null}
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
