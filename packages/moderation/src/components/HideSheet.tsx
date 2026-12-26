// Hide a post or a comment straight from its menu (K89), for a group's
// organizers: a note for the record, then Hide. The server checks that the
// subject is in a group the caller organizes and is not their own; an open
// case on it closes with the hide.
import type { Client } from '@kv/kernel';
import { errorText, term } from '@kv/localization';
import { Button, Input, Sheet, Text } from '@kv/ui/native';
import { useState } from 'react';
import { View } from 'react-native';

import { act, MAX_ACTION_NOTE } from '../index';

export type HideSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: Client;
  subjectType: 'post' | 'comment';
  subjectId: string;
  /** After the hide: the app drops the post or comment from view. */
  onHidden: () => void;
};

export function HideSheet({
  open,
  onOpenChange,
  client,
  subjectType,
  subjectId,
  onHidden,
}: HideSheetProps) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tooLong = Array.from(note.trim()).length > MAX_ACTION_NOTE;

  const close = (next: boolean) => {
    if (!next) {
      setNote('');
      setError(null);
    }
    onOpenChange(next);
  };

  const hide = async () => {
    setBusy(true);
    setError(null);
    const res = await act(client, { subjectType, subjectId }, 'hide', note);
    setBusy(false);
    if (!res.ok) return setError(res.code);
    setNote('');
    onHidden();
  };

  return (
    <Sheet
      open={open}
      onOpenChange={close}
      title={term(
        subjectType === 'post' ? 'moderation.hide.postTitle' : 'moderation.hide.commentTitle',
      )}
      description={term('moderation.hide.body')}
      scrolls
    >
      <View className="gap-3">
        <Input
          testID="hide-note"
          label={term('moderation.case.note')}
          value={note}
          onChangeText={setNote}
          multiline
          editable={!busy}
          error={
            tooLong ? term('moderation.case.noteTooLong', { max: MAX_ACTION_NOTE }) : undefined
          }
        />
        {error ? (
          <Text tone="destructive" accessibilityRole="alert">
            {errorText(error)}
          </Text>
        ) : null}
        <Button
          testID="hide-confirm"
          variant="destructive"
          label={term('moderation.hide.confirm')}
          disabled={busy || tooLong || note.trim() === ''}
          onPress={() => void hide()}
        />
        <Button variant="ghost" label={term('moderation.cancel')} onPress={() => close(false)} />
      </View>
    </Sheet>
  );
}
