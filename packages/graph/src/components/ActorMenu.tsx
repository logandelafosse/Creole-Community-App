import { term } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { Button, Sheet, Text } from '@kv/ui/native';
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
  /** Adds Report; the app opens the report sheet (graph doesn't use moderation). */
  onReport?: () => void;
  /** Open straight at the Block or Mute question, such as after a report. */
  ask?: 'block' | 'mute' | null;
  busy?: boolean;
};

type Confirm = 'block' | 'mute' | null;

/**
 * Report, mute and block for one person or page. Block and mute each ask once
 * more and say what will change. Neither is ever shown to the other person.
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
  onReport,
  ask = null,
  busy = false,
}: ActorMenuProps) {
  const [chosen, setChosen] = useState<Confirm>(null);
  const confirming = chosen ?? ask;
  const close = (next: boolean) => {
    if (!next) setChosen(null);
    onOpenChange(next);
  };
  // Back to the menu, or closed when the sheet was opened at the question.
  const back = () => (ask ? close(false) : setChosen(null));

  if (confirming === 'mute') {
    return (
      <Sheet
        open={open}
        onOpenChange={close}
        title={term('graph.muteConfirmTitle', { name })}
        description={term('graph.muteConfirmBody')}
      >
        <View className="gap-2">
          <Button
            testID="actor-menu-mute-confirm"
            variant="secondary"
            label={term('graph.mute')}
            disabled={busy}
            onPress={() => {
              back();
              onMute();
            }}
          />
          <Button variant="ghost" label={term('graph.cancel')} onPress={back} />
        </View>
      </Sheet>
    );
  }

  if (confirming === 'block') {
    return (
      <Sheet
        open={open}
        onOpenChange={close}
        title={term('graph.blockConfirmTitle', { name })}
        description={term('graph.blockConfirmBody')}
      >
        <Text tone="muted">
          <Term k="graph.blockStaffNote" />
        </Text>
        <View className="gap-2">
          <Button
            testID="actor-menu-block-confirm"
            variant="destructive"
            label={term('graph.block')}
            disabled={busy}
            onPress={() => {
              setChosen(null);
              onBlock();
            }}
          />
          <Button variant="ghost" label={term('graph.cancel')} onPress={back} />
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
            {/* A page that can't be muted still offers Unmute to whoever muted it earlier. */}
            {relationship.muting || relationship.canMute ? (
              <Button
                testID="actor-menu-mute"
                variant="secondary"
                label={term(relationship.muting ? 'graph.unmute' : 'graph.mute')}
                disabled={busy}
                onPress={relationship.muting ? onUnmute : () => setChosen('mute')}
              />
            ) : null}
            <Button
              testID="actor-menu-block"
              variant="destructive"
              label={term('graph.block')}
              disabled={busy}
              onPress={() => setChosen('block')}
            />
          </>
        )}
        {onReport ? (
          <Button
            testID="actor-menu-report"
            variant="destructive"
            label={term('graph.report')}
            disabled={busy}
            onPress={() => {
              close(false);
              onReport();
            }}
          />
        ) : null}
        <Button variant="ghost" label={term('graph.close')} onPress={() => close(false)} />
      </View>
    </Sheet>
  );
}
