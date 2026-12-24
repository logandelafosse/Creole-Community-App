import type { Client } from '@kv/kernel';
import { errorText, term } from '@kv/localization';
import { Button, Sheet, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { Keyboard } from 'react-native';

import { leaveConversation, sharedConversations } from '../index';

export type LeaveConversationButtonProps = {
  /** Null in a build with no backend. */
  client: Client | null;
  conversationId: string;
  /** Left: the chat is no longer mine to read. */
  onLeft: () => void;
};

/**
 * Leave a group chat (K68), after asking once in a sheet. The chat leaves my
 * list at once and comes back if the server refuses.
 */
export function LeaveConversationButton({
  client,
  conversationId,
  onLeft,
}: LeaveConversationButtonProps) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set at once, so a second tap before the re-render can't leave twice.
  const inFlight = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const leave = async () => {
    if (!client || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const undo = sharedConversations(client).drop(conversationId);
    const res = await leaveConversation(client, conversationId);
    inFlight.current = false;
    // Left, but the screen may be gone (back pressed): then go nowhere.
    if (res.ok) return live.current ? onLeft() : undefined;
    undo();
    if (!live.current) return;
    setBusy(false);
    setError(res.code);
  };

  const ask = (open: boolean) => {
    if (busy) return;
    // A keyboard left up from a message would cover the sheet.
    if (open) Keyboard.dismiss();
    setError(null);
    setAsking(open);
  };

  return (
    <>
      <Button
        variant="ghost"
        label={term('messaging.leave')}
        disabled={!client}
        onPress={() => ask(true)}
      />
      <Sheet
        open={asking}
        onOpenChange={ask}
        title={term('messaging.leave')}
        description={term('messaging.leaveConfirm')}
      >
        {error ? (
          <Text tone="destructive" accessibilityRole="alert" accessibilityLiveRegion="polite">
            {errorText(error)}
          </Text>
        ) : null}
        <Button
          variant="destructive"
          label={term('messaging.leaveYes')}
          disabled={busy}
          onPress={() => void leave()}
        />
        <Button
          variant="ghost"
          label={term('messaging.leaveNo')}
          disabled={busy}
          onPress={() => ask(false)}
        />
      </Sheet>
    </>
  );
}
