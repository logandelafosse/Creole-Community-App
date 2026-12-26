// The claims queue (K81): pending page claims, oldest first, for moderators.
// Each shows the page, who claims it, their proof and photos; a moderator
// approves or rejects it with an optional note to the claimant.
import { CLAIM_LIMITS, decideClaim, listClaims, type PendingClaim } from '@kv/actors';
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { claimProofUrl, getMediaMany } from '@kv/media';
import { Button, Card, EmptyState, ErrorState, Input, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, View } from 'react-native';

type Props = { client: Client | null; onOpenPage: (pageId: string) => void };

type State =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | {
      kind: 'ready';
      items: PendingClaim[];
      next: string | null;
      more: boolean;
      moreError?: string;
    };

/** Short-lived links to a claim's photos; photos that can't be read are left out. */
function ClaimPhotos({ client, ids }: { client: Client; ids: string[] }) {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void getMediaMany(client, ids).then(async (refs) => {
      if (!refs.ok) return;
      const links = await Promise.all(refs.value.map((m) => claimProofUrl(client, m)));
      if (live) setUrls(links.flatMap((l) => (l.ok ? [l.value] : [])));
    });
    return () => {
      live = false;
    };
  }, [client, ids]);
  if (urls.length === 0) return null;
  return (
    <View className="flex-row flex-wrap gap-3">
      {urls.map((uri, i) => (
        <Image
          key={uri}
          source={{ uri }}
          accessible
          accessibilityLabel={t('screens.claim.photo', { n: i + 1 })}
          accessibilityIgnoresInvertColors
          className="aspect-square w-32 rounded-row bg-muted dark:bg-muted-dark"
        />
      ))}
    </View>
  );
}

type RowProps = {
  client: Client;
  claim: PendingClaim;
  onOpenPage: (pageId: string) => void;
  onDecided: (approved: boolean) => void;
};

function ClaimRow({ client, claim, onOpenPage, onDecided }: RowProps) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noteTooLong, setNoteTooLong] = useState(false);

  const decide = async (approve: boolean) => {
    setBusy(true);
    setError(null);
    setNoteTooLong(false);
    const res = await decideClaim(client, claim.id, approve, note);
    setBusy(false);
    if (res.ok) return onDecided(approve);
    const fields = res.params?.fields as { note?: string } | undefined;
    if (fields?.note) setNoteTooLong(true);
    else setError(res.code);
  };

  return (
    <Card testID="claim-row" className="gap-3 p-4">
      <Button
        variant="ghost"
        label={claim.pageName}
        accessibilityHint={t('screens.moderation.claims.openPage')}
        onPress={() => onOpenPage(claim.pageId)}
        className="self-start"
      />
      <Text tone="muted">
        {t('screens.moderation.claims.claimedBy', {
          name: claim.claimantName ?? t('notifications.someone'),
        })}
      </Text>
      <Text>{claim.proof}</Text>
      <ClaimPhotos client={client} ids={claim.photoIds} />
      <Input
        label={term('screens.moderation.claims.note')}
        value={note}
        onChangeText={setNote}
        multiline
        editable={!busy}
        maxLength={CLAIM_LIMITS.note + 200}
        error={noteTooLong ? term('screens.moderation.claims.noteTooLong') : undefined}
      />
      {error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(error)}
        </Text>
      ) : null}
      <View className="flex-row gap-2">
        <Button
          testID="claim-approve"
          label={term('screens.moderation.claims.approve')}
          accessibilityLabel={t('screens.moderation.claims.approveFor', { name: claim.pageName })}
          disabled={busy}
          onPress={() => void decide(true)}
        />
        <Button
          testID="claim-reject"
          variant="destructive"
          label={term('screens.moderation.claims.reject')}
          accessibilityLabel={t('screens.moderation.claims.rejectFor', { name: claim.pageName })}
          disabled={busy}
          onPress={() => void decide(false)}
        />
      </View>
    </Card>
  );
}

export function ClaimsQueue({ client, onOpenPage }: Props) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [decided, setDecided] = useState(false);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void listClaims(client).then((res) => {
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
  }, [client, attempt]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;
  if (state.kind === 'loading') return <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  if (state.kind === 'error') {
    return (
      <ErrorState
        title={errorText(state.code)}
        retryLabel={term('app.error.retry')}
        onRetry={() => {
          setState({ kind: 'loading' });
          setAttempt((a) => a + 1);
        }}
      />
    );
  }

  const more = async () => {
    if (!state.next) return;
    setState({ ...state, more: true, moreError: undefined });
    const res = await listClaims(client, state.next);
    setState((s) =>
      s.kind !== 'ready'
        ? s
        : res.ok
          ? { ...s, items: [...s.items, ...res.value.items], next: res.value.next, more: false }
          : { ...s, more: false, moreError: res.code },
    );
  };

  return (
    <View className="gap-4">
      {decided ? (
        <Text tone="muted" accessibilityLiveRegion="polite">
          {t('screens.moderation.claims.saved')}
        </Text>
      ) : null}
      {state.items.length === 0 ? (
        <EmptyState title={term('screens.moderation.claims.empty')} />
      ) : null}
      {state.items.map((c) => (
        <ClaimRow
          key={c.id}
          client={client}
          claim={c}
          onOpenPage={onOpenPage}
          onDecided={(approved) => {
            setDecided(true);
            // Approval rejects the page's other claims on the server too.
            const gone = (i: PendingClaim) => i.id === c.id || (approved && i.pageId === c.pageId);
            setState((s) =>
              s.kind === 'ready' ? { ...s, items: s.items.filter((i) => !gone(i)) } : s,
            );
          }}
        />
      ))}
      {state.moreError ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(state.moreError)}
        </Text>
      ) : null}
      {state.next ? (
        <Button
          variant="secondary"
          label={term('screens.moderation.claims.more')}
          disabled={state.more}
          onPress={() => void more()}
        />
      ) : null}
    </View>
  );
}
