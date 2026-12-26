// Join (an open group), Ask to join (one that approves members), or Requested
// while a request waits, as the group view allows. Requested asks whether to
// take the request back. Says why a join failed.
// After a join it stays busy until the parent passes the group read again.
import { join, leave, type GroupView, type JoinResult } from '@kv/groups';
import { useRequestGate, type Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Button, Sheet, Text } from '@kv/ui/native';
import { useState } from 'react';
import { View } from 'react-native';

import { groupsChanged } from './changed';

type Props = {
  client: Client;
  group: GroupView;
  onJoined: (result: JoinResult) => void;
  /** The request was taken back: read the group again. */
  onWithdrawn: () => void;
};

/** Requested: opens a sheet that takes the request back. */
function RequestedButton({ client, group, onWithdrawn }: Omit<Props, 'onJoined'>) {
  const gate = useRequestGate(client);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const withdraw = async () => {
    setBusy(true);
    setError(null);
    // Leaving a group I only asked to join withdraws the request.
    const answer = gate.shared('withdraw', async () => {
      const res = await leave(client, group.id);
      // Lists of groups read again even when this screen is gone.
      if (res.ok) groupsChanged();
      return res;
    });
    await gate.latest(
      'withdraw',
      () => answer,
      (res) => {
        if (res.ok) {
          setAsking(false);
          return onWithdrawn();
        }
        setBusy(false);
        setError(res.code);
      },
    );
  };

  return (
    // One element, so the closed sheet takes no gap in the card.
    <View>
      <Button
        testID="group-requested"
        variant="secondary"
        label={term('groups.card.requested')}
        accessibilityHint={t('groups.card.requestedHint')}
        disabled={busy}
        onPress={() => {
          setError(null);
          setAsking(true);
        }}
      />
      <Sheet
        open={asking}
        onOpenChange={(open) => (busy ? undefined : setAsking(open))}
        title={term('groups.withdraw.title', { name: group.name })}
        description={term('groups.withdraw.body')}
      >
        {error ? (
          <Text tone="destructive" accessibilityRole="alert">
            {errorText(error)}
          </Text>
        ) : null}
        <Button
          testID="group-withdraw-confirm"
          variant="destructive"
          label={term('groups.withdraw.yes')}
          disabled={busy}
          onPress={() => void withdraw()}
        />
        <Button
          variant="ghost"
          label={term('groups.withdraw.no')}
          disabled={busy}
          onPress={() => setAsking(false)}
        />
      </Sheet>
    </View>
  );
}

export function JoinButton({ client, group, onJoined, onWithdrawn }: Props) {
  // The group view the press was made on; a new one from the parent ends it.
  const [pressedOn, setPressedOn] = useState<GroupView | null>(null);
  const busy = pressedOn === group;
  const [error, setError] = useState<string | null>(null);

  const ask = async () => {
    setPressedOn(group);
    setError(null);
    const res = await join(client, group.id);
    if (res.ok) {
      groupsChanged();
      return onJoined(res.value);
    }
    setPressedOn(null);
    setError(res.code);
  };

  return (
    <>
      {group.membership === 'requested' ? (
        <RequestedButton client={client} group={group} onWithdrawn={onWithdrawn} />
      ) : group.may.join ? (
        <Button
          testID="group-join"
          label={term(group.joinPolicy === 'open' ? 'groups.card.join' : 'groups.card.askToJoin')}
          disabled={busy}
          onPress={() => void ask()}
        />
      ) : null}
      {error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(error)}
        </Text>
      ) : null}
    </>
  );
}
