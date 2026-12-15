import { term } from '@kv/localization';
import { Button, Sheet } from '@kv/ui/native';
import { useState } from 'react';
import { View } from 'react-native';

import type { Relationship } from '../index';

export type ActorMenuProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The person's or page's name, as shown on their profile. */
  name: string;
  relationship: Relationship;
  onMute: () => void;
  onUnmute: () => void;
  onBlock: () => void;
  onUnblock: () => void;
  busy?: boolean;
};

/**
 * Mute and block for one person or page. Block asks once more, because it
 * also removes follows both ways. Neither is ever shown to the other person.
 */
export function ActorMenu({
  open,
  onOpenChange,
  name,
  relationship,
  onMute,
  onUnmute,
  onBlock,
  onUnblock,
  busy = false,
}: ActorMenuProps) {
  const [confirming, setConfirming] = useState(false);
  const close = (next: boolean) => {
    if (!next) setConfirming(false);
    onOpenChange(next);
  };

  if (confirming) {
    return (
      <Sheet
        open={open}
        onOpenChange={close}
        title={term('graph.blockConfirmTitle', { name })}
        description={term('graph.blockConfirmBody')}
      >
        <View className="gap-2">
          <Button
            testID="actor-menu-block-confirm"
            variant="destructive"
            label={term('graph.block')}
            disabled={busy}
            onPress={() => {
              setConfirming(false);
              onBlock();
            }}
          />
          <Button
            variant="ghost"
            label={term('graph.cancel')}
            onPress={() => setConfirming(false)}
          />
        </View>
      </Sheet>
    );
  }

  return (
    <Sheet open={open} onOpenChange={close} title={term('graph.menuTitle', { name })}>
      <View className="gap-2">
        {relationship.blocking ? (
          <Button
            testID="actor-menu-unblock"
            variant="secondary"
            label={term('graph.unblock')}
            disabled={busy}
            onPress={onUnblock}
          />
        ) : (
          <>
            <Button
              testID="actor-menu-mute"
              variant="secondary"
              label={term(relationship.muting ? 'graph.unmute' : 'graph.mute')}
              disabled={busy}
              onPress={relationship.muting ? onUnmute : onMute}
            />
            <Button
              testID="actor-menu-block"
              variant="destructive"
              label={term('graph.block')}
              disabled={busy}
              onPress={() => setConfirming(true)}
            />
          </>
        )}
        <Button variant="ghost" label={term('graph.close')} onPress={() => close(false)} />
      </View>
    </Sheet>
  );
}
