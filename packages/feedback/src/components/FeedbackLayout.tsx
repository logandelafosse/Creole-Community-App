import Ionicons from '@expo/vector-icons/Ionicons';
import { shownLabel, term, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { color, softShadow } from '@kv/ui';
import { Button, Text } from '@kv/ui/native';
import type { ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  useColorScheme,
  View,
} from 'react-native';

export type FeedbackTopProps = {
  title: Shown;
  onBack?: () => void;
  /** A text action at the end, such as Cancel. */
  action?: { label: Shown; onPress: () => void; disabled?: boolean };
};

/** The top of a feedback screen: a round Back button or a text action, and the title. */
export function FeedbackTop({ title, onBack, action }: FeedbackTopProps) {
  const scheme = useColorScheme();
  return (
    <View className="min-h-11 flex-row items-center gap-3 px-4 pt-5">
      {onBack ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={shownLabel(term('feedback.back'))}
          onPress={onBack}
          className="bg-card dark:bg-card-dark min-h-11 min-w-11 items-center justify-center rounded-full active:scale-[0.97]"
          style={softShadow}
        >
          <Ionicons name="chevron-back" size={22} color={color('foreground', scheme)} />
        </Pressable>
      ) : null}
      <Text
        variant="heading"
        accessibilityRole="header"
        accessibilityLabel={shownLabel(title)}
        className="flex-1"
      >
        <ShownText value={title} />
      </Text>
      {action ? (
        <Button
          variant="ghost"
          label={action.label}
          onPress={action.onPress}
          disabled={action.disabled}
          className="px-2"
        />
      ) : null}
    </View>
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
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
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
