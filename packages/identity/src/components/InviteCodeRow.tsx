// One invite code in the admin's list: its uses and expiry, who joined with
// it, and a way to cancel it after a confirm step.
import { useRequestGate, type Client } from '@kv/kernel';
import { errorText, formatDate, t, term } from '@kv/localization';
import { Button, Text } from '@kv/ui/native';
import { useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import {
  cancelInviteCode,
  INVITE_USES_LIMIT,
  listInviteUses,
  type InviteCode,
  type InviteUse,
} from '../admin';

type Uses =
  { kind: 'loading' } | { kind: 'error'; code: string } | { kind: 'ready'; items: InviteUse[] };

const day = (iso: string) => formatDate(new Date(iso));

function limitText(code: InviteCode): string {
  if (code.cancelledAt) return t('screens.admin.codes.cancelled', { date: day(code.cancelledAt) });
  if (!code.expiresAt) return t('screens.admin.codes.noExpiry');
  return t(code.expired ? 'screens.admin.codes.expired' : 'screens.admin.codes.expires', {
    date: day(code.expiresAt),
  });
}

function personName(use: InviteUse): string {
  if (use.name) return use.name;
  return use.standing === 'member'
    ? t('screens.admin.staff.unnamed')
    : t(`screens.admin.codes.${use.standing}`);
}

function UseList({ uses, total }: { uses: InviteUse[]; total: number }) {
  const missing = total - uses.length;
  return (
    <View className="gap-2">
      {uses.map((use) => (
        <View key={use.accountId} testID="invite-use">
          <Text>{personName(use)}</Text>
          <Text variant="caption" tone="muted">
            {t('screens.admin.codes.usedOn', { date: day(use.usedAt) })}
          </Text>
        </View>
      ))}
      {uses.length >= INVITE_USES_LIMIT ? (
        <Text variant="caption" tone="muted">
          {t('screens.admin.codes.usesLimit', { max: INVITE_USES_LIMIT })}
        </Text>
      ) : missing > 0 ? (
        <Text variant="caption" tone="muted">
          {t('screens.admin.codes.erased', { count: missing })}
        </Text>
      ) : null}
    </View>
  );
}

export type InviteCodeRowProps = {
  client: Client;
  code: InviteCode;
  /** The code was cancelled now. */
  onCancelled: (id: number) => void;
  /** The server knew more than this row: read the list again. */
  onStale: () => void;
};

export function InviteCodeRow({ client, code, onCancelled, onStale }: InviteCodeRowProps) {
  const gate = useRequestGate();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const [uses, setUses] = useState<Uses | null>(null);
  // Set at the press, before the screen draws again, so a double tap sends once.
  const sending = useRef(false);

  const open = !code.cancelledAt && !code.expired && code.uses < code.maxUses;

  const cancel = async () => {
    if (sending.current) return;
    sending.current = true;
    setAsking(false);
    setBusy(true);
    setNote(null);
    const res = await cancelInviteCode(client, code.id);
    sending.current = false;
    setBusy(false);
    if (!res.ok) return setNote({ text: errorText(res.code), error: true });
    if (res.value) return onCancelled(code.id);
    setNote({ text: t('screens.admin.codes.cancelNothing'), error: false });
    onStale();
  };

  const showUses = () => {
    if (uses) return setUses(null);
    setUses({ kind: 'loading' });
    void gate.latest(
      'uses',
      () => listInviteUses(client, code.id),
      (res) =>
        // Closed while it loaded: stay closed.
        setUses((shown) =>
          shown
            ? res.ok
              ? { kind: 'ready', items: res.value }
              : { kind: 'error', code: res.code }
            : null,
        ),
    );
  };

  return (
    <View testID="invite-code-row" className="rounded-row bg-muted dark:bg-muted-dark gap-1 p-3">
      <Text variant="label">{t('screens.admin.codes.row', { id: code.id })}</Text>
      <Text>{t('screens.admin.codes.usage', { uses: code.uses, max: code.maxUses })}</Text>
      <Text variant="caption" tone="muted">
        {limitText(code)}
      </Text>
      <Text variant="caption" tone="muted">
        {t('screens.admin.codes.made', { date: day(code.createdAt) })}
      </Text>
      {note ? (
        <Text
          tone={note.error ? 'destructive' : 'muted'}
          accessibilityRole={note.error ? 'alert' : undefined}
          accessibilityLiveRegion="polite"
        >
          {note.text}
        </Text>
      ) : null}
      {asking && open ? (
        <View className="gap-2 pt-1">
          <Text accessibilityLiveRegion="polite">
            {t('screens.admin.codes.cancelConfirm', { id: code.id })}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Button
              variant="destructive"
              label={term('screens.admin.codes.cancelYes')}
              onPress={() => void cancel()}
            />
            <Button
              variant="secondary"
              label={term('screens.admin.codes.cancelNo')}
              onPress={() => setAsking(false)}
            />
          </View>
        </View>
      ) : open || code.uses > 0 ? (
        <View className="flex-row flex-wrap gap-2 pt-1">
          {code.uses > 0 ? (
            <Button
              variant="ghost"
              label={term('screens.admin.codes.usedBy')}
              accessibilityLabel={t('screens.admin.codes.usedByName', { id: code.id })}
              accessibilityState={{ expanded: uses !== null }}
              onPress={showUses}
            />
          ) : null}
          {open ? (
            <Button
              variant="destructive"
              label={term('screens.admin.codes.cancel')}
              accessibilityLabel={t('screens.admin.codes.cancelName', { id: code.id })}
              disabled={busy}
              onPress={() => {
                setNote(null);
                setAsking(true);
              }}
            />
          ) : null}
        </View>
      ) : null}
      {uses?.kind === 'loading' ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : null}
      {uses?.kind === 'error' ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(uses.code)}
        </Text>
      ) : null}
      {uses?.kind === 'ready' ? <UseList uses={uses.items} total={code.uses} /> : null}
    </View>
  );
}
