import { term, type Shown } from '@kv/localization';
import { ScreenTop } from '@kv/ui/native';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, ScrollView, View } from 'react-native';

export type FeedbackTopProps = {
  title: Shown;
  onBack?: () => void;
  /** A text action at the end, such as Cancel. */
  action?: { label: Shown; onPress: () => void; disabled?: boolean };
};

/** The top of a feedback screen: the kit's ScreenTop, with a round Back button or a text action. */
export function FeedbackTop({ title, onBack, action }: FeedbackTopProps) {
  return (
    <ScreenTop title={title} onBack={onBack} backLabel={term('feedback.back')} action={action} />
  );
}

/**
 * A feedback screen: its top, content that scrolls, and the main button kept
 * at the bottom, above the keyboard.
 */
export function FeedbackLayout({
  top,
  footer,
  children,
}: {
  top: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    // Padding on both phones: Android draws edge to edge, so the window doesn't
    // shrink for the keyboard.
    <KeyboardAvoidingView
      testID="feedback-keyboard"
      behavior="padding"
      className="bg-background dark:bg-background-dark flex-1"
    >
      {top}
      <ScrollView
        className="flex-1"
        contentContainerClassName="gap-3 px-4 pb-6 pt-4"
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
      {footer ? <View className="gap-1.5 px-4 pb-7 pt-2">{footer}</View> : null}
    </KeyboardAvoidingView>
  );
}
