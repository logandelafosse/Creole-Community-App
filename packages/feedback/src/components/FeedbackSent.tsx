import Ionicons from '@expo/vector-icons/Ionicons';
import { shownLabel, term } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { color } from '@kv/ui';
import { Button, decorative, focusTarget, moveFocus, Text, useColorScheme } from '@kv/ui/native';
import { useEffect, useRef, type ComponentRef } from 'react';
import { ScrollView, View } from 'react-native';

export type FeedbackSentProps = {
  reference: string;
  /** A visitor has no history and goes back to sign-in. */
  signedIn: boolean;
  /** An account still at a sign-up step: Done goes back there, as Settings isn't open to it. */
  atStep?: boolean;
  onDone: () => void;
  /** "See your feedback" (members). */
  onHistory?: () => void;
};

/** "Thanks. The team has it." (US-FB-07): the reference, and focus on the heading. */
export function FeedbackSent({
  reference,
  signedIn,
  atStep = false,
  onDone,
  onHistory,
}: FeedbackSentProps) {
  const back = atStep
    ? term('feedback.sent.backToStep')
    : term(signedIn ? 'feedback.sent.back' : 'feedback.sent.backToSignIn');
  const scheme = useColorScheme();
  const heading = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => moveFocus(heading.current), []);
  return (
    <ScrollView
      className="bg-background dark:bg-background-dark flex-1"
      contentContainerClassName="grow gap-4 px-6 pb-7 pt-16"
    >
      <View
        className="bg-success-soft dark:bg-success-soft-dark h-24 w-24 items-center justify-center rounded-full"
        {...decorative}
      >
        <Ionicons name="checkmark" size={48} color={color('success', scheme)} />
      </View>
      <View
        ref={heading}
        accessible
        accessibilityRole="header"
        accessibilityLabel={shownLabel(term('feedback.sent.heading'))}
        className="mt-2"
        {...focusTarget}
      >
        <Text variant="display">
          <Term k="feedback.sent.heading" />
        </Text>
      </View>
      <Text>
        <Term k="feedback.sent.body" />
      </Text>
      <View className="rounded-row bg-muted dark:bg-muted-dark gap-1 p-4">
        <Text variant="caption" tone="muted">
          <Term k="feedback.sent.reference" />
        </Text>
        <Text variant="title" className="tracking-wider">
          {reference}
        </Text>
        {signedIn ? (
          <Text variant="caption" tone="muted">
            <Term k="feedback.sent.listed" />
          </Text>
        ) : null}
      </View>
      <View className="flex-1" />
      <Button label={back} onPress={onDone} />
      {onHistory ? (
        <Button
          testID="feedback-sent-history"
          variant="ghost"
          label={term('feedback.sent.history')}
          onPress={onHistory}
        />
      ) : null}
    </ScrollView>
  );
}
