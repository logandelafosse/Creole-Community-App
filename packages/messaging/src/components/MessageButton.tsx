import type { Client } from '@kv/kernel';
import { errorText, shownLabel, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { canMessage, openDirect, SEND_STOPS } from '../index';

const OFF = term('screens.actor.messageOff');

export type MessageButtonProps = {
  client: Client;
  actorId: string;
  /** Gets the direct conversation's id, new or not. */
  onOpen: (conversationId: string) => void;
};

/**
 * A profile's Message button. It asks the server whether I may write to this
 * member and stays disabled, with the reason, until I may. Pressing it opens
 * or starts our direct conversation (the only caller of openDirect).
 */
export function MessageButton({ client, actorId, onOpen }: MessageButtonProps) {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  // Set at once, so a second tap before the re-render can't open twice.
  const opening = useRef(false);

  useEffect(() => {
    live.current = true;
    void canMessage(client, actorId).then((res) => {
      if (!live.current) return;
      setAllowed(res.ok && res.value === true);
      if (!res.ok) setError(errorText(res.code));
    });
    return () => {
      live.current = false;
    };
  }, [client, actorId]);

  const open = async () => {
    if (!allowed || opening.current) return;
    opening.current = true;
    setBusy(true);
    setError(null);
    const res = await openDirect(client, actorId);
    opening.current = false;
    if (!live.current) return;
    setBusy(false);
    if (res.ok) return onOpen(res.value);
    setError(errorText(res.code));
    if (SEND_STOPS.includes(res.code)) setAllowed(false);
  };

  return (
    <View className="gap-2">
      <Button
        testID="profile-message"
        variant="secondary"
        label={term('screens.actor.message')}
        disabled={allowed !== true || busy}
        onPress={() => void open()}
      />
      {error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {error}
        </Text>
      ) : allowed === false ? (
        <Text
          variant="caption"
          tone="muted"
          className="text-center"
          accessibilityLabel={shownLabel(OFF)}
        >
          <ShownText value={OFF} />
        </Text>
      ) : null}
    </View>
  );
}
