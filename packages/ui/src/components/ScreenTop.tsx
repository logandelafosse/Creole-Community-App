import Ionicons from '@expo/vector-icons/Ionicons';
import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { useColorScheme } from '../colorScheme';
import { color, softShadow } from '../tokens';
import { Button } from './Button';
import { Text } from './Text';

export type ScreenTopProps = {
  /** The screen's name: term('key') or text made from data. */
  title: Shown;
  /** Shows the round Back button. */
  onBack?: () => void;
  /** The Back button's accessible name, such as term('screens.back'). Needed with onBack. */
  backLabel?: Shown;
  backTestID?: string;
  /** A text action at the end, such as Cancel or Leave chat. */
  action?: { label: Shown; onPress: () => void; disabled?: boolean; testID?: string };
  /** A control of the screen's own at the end, in place of action (such as a module's Leave button). */
  end?: ReactNode;
};

/**
 * The top of every screen opened from another one: a round white Back button,
 * the screen's name, and an optional text action at the end. Tab screens use
 * the app header instead (docs/design/README.md, Screen tops).
 */
export function ScreenTop({ title, onBack, backLabel, backTestID, action, end }: ScreenTopProps) {
  const scheme = useColorScheme();
  return (
    <View className="min-h-11 flex-row items-center gap-3 px-4 pb-1 pt-3">
      {onBack ? (
        <Pressable
          testID={backTestID}
          accessibilityRole="button"
          accessibilityLabel={backLabel ? shownLabel(backLabel) : undefined}
          hitSlop={4}
          onPress={onBack}
          className="min-h-11 min-w-11 items-center justify-center rounded-full bg-card active:scale-[0.97] dark:bg-card-dark"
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
          testID={action.testID}
          className="px-2"
        />
      ) : null}
      {end}
    </View>
  );
}
