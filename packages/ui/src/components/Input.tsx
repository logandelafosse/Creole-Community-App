import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { useId, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Platform, TextInput, View, type TextInputProps } from 'react-native';

import { cn } from '../cn';
import { useColorScheme } from '../colorScheme';
import { color } from '../tokens';
import { Text } from './Text';

export type InputProps = Omit<TextInputProps, 'allowFontScaling' | 'maxFontSizeMultiplier'> & {
  /** Visible label: term('key'), or text made from data. Also the accessible name. */
  label: Shown;
  /** Error message: term('key') or errorText(code). Announced to screen readers. */
  error?: Shown;
  className?: string;
  /** A round 44 point button inside the field's end, such as the one that opens PickInput's list. */
  trailing?: ReactNode;
  /** The field itself, to move focus to it (an error the screen found). */
  ref?: Ref<ComponentRef<typeof TextInput>>;
};

export function Input({ label, error, className, trailing, ...props }: InputProps) {
  const id = useId();
  const scheme = useColorScheme();
  const field = (
    <TextInput
      accessibilityLabel={props.accessibilityLabel ?? shownLabel(label)}
      accessibilityLabelledBy={id}
      aria-invalid={error ? true : undefined}
      // iOS has no live regions, so VoiceOver hears the error with the field.
      accessibilityHint={error && Platform.OS === 'ios' ? shownLabel(error) : undefined}
      className={cn(
        'min-h-button rounded-3xl border-[1.5px] px-4 py-2.5 font-body text-body',
        'bg-input text-input-foreground dark:bg-input-dark dark:text-input-foreground-dark',
        error
          ? 'border-destructive dark:border-destructive-dark'
          : 'border-border dark:border-border-dark',
        trailing ? 'pr-14' : null,
        className,
      )}
      placeholderTextColor={color('muted-foreground', scheme)}
      {...props}
    />
  );
  return (
    <View className="gap-1.5">
      <Text nativeID={id} variant="label">
        <ShownText value={label} />
      </Text>
      {trailing ? (
        <View className="justify-center">
          {field}
          <View className="absolute right-1">{trailing}</View>
        </View>
      ) : (
        field
      )}
      {error ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          variant="caption"
          tone="destructive"
        >
          <ShownText value={error} />
        </Text>
      ) : null}
    </View>
  );
}
