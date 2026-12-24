import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Platform, Pressable, Switch, View } from 'react-native';

import { ariaState } from '../a11y';
import { cn } from '../cn';
import { useColorScheme } from '../colorScheme';
import { color } from '../tokens';
import { Text } from './Text';

export type SwitchRowProps = {
  label: Shown;
  value: boolean;
  onValueChange: (value: boolean) => void;
  /** Ignores changes (while the screen is busy); the platform switch shows it. */
  disabled?: boolean;
  testID?: string;
  className?: string;
};

// An on/off setting: its label, then the platform switch. The whole row is
// the press target and the one switch a screen reader hears; the platform
// switch inside is hidden from it. The row is at least 44 points tall. The off
// track uses muted-foreground, which keeps 3:1 against the card in both themes.
// On web, react-native-web's Switch is a real checkbox that ignores the hiding
// props, so it would be a second, unnamed tab stop and a click would flip the
// value twice; there the row draws a plain track and thumb instead.
export function SwitchRow({
  label,
  value,
  onValueChange,
  disabled = false,
  testID,
  className,
}: SwitchRowProps) {
  const scheme = useColorScheme();
  const off = color('muted-foreground', scheme);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityLabel={shownLabel(label)}
      {...ariaState({ checked: value, disabled })}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      className={cn('min-h-11 w-full flex-row items-center gap-3', className)}
    >
      <Text className="flex-1">
        <ShownText value={label} />
      </Text>
      {Platform.OS === 'web' ? (
        <WebSwitchLook value={value} disabled={disabled} testID={testID} />
      ) : (
        <Switch
          testID={testID ? `${testID}-control` : undefined}
          accessible={false}
          accessibilityRole="none"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          value={value}
          disabled={disabled}
          onValueChange={onValueChange}
          trackColor={{ true: color('primary', scheme), false: off }}
          ios_backgroundColor={off}
        />
      )}
    </Pressable>
  );
}

// The web switch's look only: no input, no focus, no press of its own.
function WebSwitchLook({
  value,
  disabled,
  testID,
}: {
  value: boolean;
  disabled: boolean;
  testID?: string;
}) {
  return (
    <View
      testID={testID ? `${testID}-control` : undefined}
      aria-hidden
      pointerEvents="none"
      className={cn(
        'h-6 w-11 justify-center rounded-full px-0.5',
        value
          ? 'items-end bg-primary dark:bg-primary-dark'
          : 'items-start bg-muted-foreground dark:bg-muted-foreground-dark',
        disabled && 'opacity-50',
      )}
    >
      <View className="h-5 w-5 rounded-full bg-card dark:bg-card-dark" />
    </View>
  );
}
