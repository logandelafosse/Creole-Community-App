// Accounts waiting for approval (K90), the longest wait first. An admin
// approves one (it moves on to the rules step) or declines it, after a
// confirm step (the daily cleanup removes it).
import type { Client } from '@kv/kernel';
import { errorText, formatDate, t, term } from '@kv/localization';
import { Button, Card, EmptyState, ErrorState, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { listPendingAccounts, type PendingAccount } from '../admin';
import { approveAccount } from '../invite';

type State =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | { kind: 'ready'; items: PendingAccount[] };

function who(account: PendingAccount): string {
  return account.name ?? account.email ?? t('screens.admin.pending.unnamed');
}

type RowProps = {
  client: Client;
  account: PendingAccount;
  onDecided: (approved: boolean) => void;
};

function PendingRow({ client, account, onDecided }: RowProps) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = who(account);

  const decide = async (approve: boolean) => {
    setBusy(true);
    setError(null);
    const res = await approveAccount(client, account.id, approve);
    setBusy(false);
    if (res.ok) onDecided(approve);
    else setError(res.code);
  };

  return (
    <View
      testID="pending-account-row"
      className="rounded-row bg-muted dark:bg-muted-dark gap-2 p-3"
    >
      {account.name ? <Text variant="label">{account.name}</Text> : null}
      <Text>{account.email ?? t('screens.admin.pending.noEmail')}</Text>
      <Text variant="caption" tone="muted">
        {t('screens.admin.pending.since', { date: formatDate(new Date(account.waitingSince)) })}
      </Text>
      {error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(error)}
        </Text>
      ) : null}
      {asking ? (
        <View className="gap-2">
          <Text accessibilityLiveRegion="polite">
            {t('screens.admin.pending.declineConfirm', { name })}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Button
              variant="destructive"
              label={term('screens.admin.pending.declineYes')}
              disabled={busy}
              onPress={() => void decide(false)}
            />
            <Button
              variant="secondary"
              label={term('screens.admin.pending.declineNo')}
              disabled={busy}
              onPress={() => setAsking(false)}
            />
          </View>
        </View>
      ) : (
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={term('screens.admin.pending.approve')}
            accessibilityLabel={t('screens.admin.pending.approveName', { name })}
            disabled={busy}
            onPress={() => void decide(true)}
          />
          <Button
            variant="destructive"
            label={term('screens.admin.pending.decline')}
            accessibilityLabel={t('screens.admin.pending.declineName', { name })}
            disabled={busy}
            onPress={() => setAsking(true)}
          />
        </View>
      )}
    </View>
  );
}

export function PendingAccounts({ client }: { client: Client }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void listPendingAccounts(client).then((res) => {
      if (live)
        setState(res.ok ? { kind: 'ready', items: res.value } : { kind: 'error', code: res.code });
    });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  return (
    <Card>
      <Text variant="title" accessibilityRole="header">
        {t('screens.admin.pending.title')}
      </Text>
      {state.kind === 'loading' ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : null}
      {state.kind === 'error' ? (
        <ErrorState
          inline
          title={errorText(state.code)}
          retryLabel={term('app.error.retry')}
          onRetry={() => {
            setState({ kind: 'loading' });
            setAttempt((a) => a + 1);
          }}
        />
      ) : null}
      {done ? (
        <Text tone="muted" accessibilityLiveRegion="polite">
          {done}
        </Text>
      ) : null}
      {state.kind === 'ready' && state.items.length === 0 ? (
        <EmptyState title={term('screens.admin.pending.empty')} />
      ) : null}
      {state.kind === 'ready'
        ? state.items.map((account) => (
            <PendingRow
              key={account.id}
              client={client}
              account={account}
              onDecided={(approved) => {
                const name = who(account);
                setDone(
                  approved
                    ? t('screens.admin.pending.approved', { name })
                    : t('screens.admin.pending.declined', { name }),
                );
                setState((s) =>
                  s.kind === 'ready'
                    ? { ...s, items: s.items.filter((i) => i.id !== account.id) }
                    : s,
                );
              }}
            />
          ))
        : null}
    </Card>
  );
}
