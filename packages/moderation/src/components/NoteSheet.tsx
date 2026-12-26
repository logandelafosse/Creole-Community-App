// Asks before a moderation action that has no case screen: what it does, a note for the
// record, then the button that does it.
import type { Result } from '@kv/kernel';
import { errorText, term, type TermRef } from '@kv/localization';
import { Button, Input, Sheet, Text } from '@kv/ui/native';
import { useState } from 'react';
import { View } from 'react-native';

import { MAX_ACTION_NOTE } from '../index';

export type NoteSheetProps<T> = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: TermRef;
  description: TermRef;
  confirm: TermRef;
  /** Prefix of the test ids: `<id>-note` and `<id>-confirm`. */
  id: string;
  submit: (note: string) => Promise<Result<T>>;
  /** After it went through, with the answer; the sheet stays open until its owner closes it. */
  onDone: (answer: T) => void;
};

export function NoteSheet<T>({
  open,
  onOpenChange,
  title,
  description,
  confirm,
  id,
  submit,
  onDone,
}: NoteSheetProps<T>) {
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

  const send = async () => {
    setBusy(true);
    setError(null);
    const res = await submit(note);
    setBusy(false);
    if (!res.ok) return setError(res.code);
    setNote('');
    onDone(res.value);
  };

  return (
    <Sheet open={open} onOpenChange={close} title={title} description={description} scrolls>
      <View className="gap-3">
        <Input
          testID={`${id}-note`}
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
          testID={`${id}-confirm`}
          variant="destructive"
          label={confirm}
          disabled={busy || tooLong || note.trim() === ''}
          onPress={() => void send()}
        />
        <Button variant="ghost" label={term('moderation.cancel')} onPress={() => close(false)} />
      </View>
    </Sheet>
  );
}
