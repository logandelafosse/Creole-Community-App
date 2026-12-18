// Join (an open group), Ask to join (one that approves members), or Requested
// while a request waits, as the group view allows. Says why a join failed.
// After a join it stays busy until the parent passes the group read again.
import { join, type GroupView, type JoinResult } from '@kv/groups';
import type { Client } from '@kv/kernel';
import { errorText, term } from '@kv/localization';
import { Button, Text } from '@kv/ui/native';
import { useState } from 'react';

import { groupsChanged } from './changed';

type Props = { client: Client; group: GroupView; onJoined: (result: JoinResult) => void };

export function JoinButton({ client, group, onJoined }: Props) {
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
        <Button
          testID="group-requested"
          variant="secondary"
          label={term('groups.card.requested')}
          disabled
        />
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
