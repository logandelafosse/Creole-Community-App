import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Button, Chip, Input, Sheet, Text } from '@kv/ui/native';
import { useState, type ReactNode } from 'react';
import { View } from 'react-native';

import {
  MAX_REPORT_NOTE,
  report,
  REPORT_REASONS,
  type ReportReason,
  type SubjectType,
} from '../index';

export type ReportSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: Client;
  subjectType: SubjectType;
  subjectId: string;
  /**
   * Shown with the thank-you once the report is in, such as Block and Mute for
   * the author. The app supplies it (moderation doesn't use graph).
   */
  after?: ReactNode;
};

type Step = { kind: 'choose' } | { kind: 'sending' } | { kind: 'done' };

/**
 * Report anything registered on the server: pick a reason, add a note if you
 * like, then a thank-you. Nobody is ever told who reported them.
 */
export function ReportSheet({
  open,
  onOpenChange,
  client,
  subjectType,
  subjectId,
  after,
}: ReportSheetProps) {
  const [step, setStep] = useState<Step>({ kind: 'choose' });
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const close = (next: boolean) => {
    if (!next) {
      setStep({ kind: 'choose' });
      setReason(null);
      setNote('');
      setError(null);
    }
    onOpenChange(next);
  };

  const send = async () => {
    if (!reason) return;
    setStep({ kind: 'sending' });
    setError(null);
    const res = await report(client, subjectType, subjectId, reason, note);
    if (res.ok) {
      setStep({ kind: 'done' });
    } else {
      setStep({ kind: 'choose' });
      setError(errorText(res.code));
    }
  };

  if (step.kind === 'done') {
    return (
      <Sheet
        open={open}
        onOpenChange={close}
        title={term('moderation.reportDoneTitle')}
        description={term('moderation.reportDoneBody')}
      >
        <View className="gap-2">
          {after}
          <Button
            testID="report-done"
            variant="ghost"
            label={term('moderation.close')}
            onPress={() => close(false)}
          />
        </View>
      </Sheet>
    );
  }

  const tooLong = note.length > MAX_REPORT_NOTE;
  return (
    <Sheet
      open={open}
      onOpenChange={close}
      title={term('moderation.reportTitle')}
      description={term('moderation.reportIntro')}
    >
      <View className="gap-3">
        <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup">
          {REPORT_REASONS.map((code) => (
            <Chip
              key={code}
              testID={`report-reason-${code}`}
              role="radio"
              label={term(`moderation.reasons.${code}`)}
              selected={reason === code}
              onPress={() => setReason(code)}
            />
          ))}
        </View>
        <Input
          testID="report-note"
          label={term('moderation.reportNote')}
          value={note}
          onChangeText={setNote}
          multiline
          error={tooLong ? t('moderation.reportNoteTooLong', { max: MAX_REPORT_NOTE }) : undefined}
        />
        {error ? (
          <Text tone="destructive" accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
        <Button
          testID="report-send"
          label={term('moderation.reportSend')}
          disabled={!reason || tooLong || step.kind === 'sending'}
          onPress={() => void send()}
        />
        <Button variant="ghost" label={term('moderation.cancel')} onPress={() => close(false)} />
      </View>
    </Sheet>
  );
}
