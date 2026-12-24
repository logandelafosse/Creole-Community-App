import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { useId, type ComponentRef, type Ref } from 'react';
import { TextInput, View, type TextInputProps } from 'react-native';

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
  /** The field itself, to move focus to it (an error the screen found). */
  ref?: Ref<ComponentRef<typeof TextInput>>;
};

export function Input({ label, error, className, ...props }: InputProps) {
  const id = useId();
  const scheme = useColorScheme();
  return (
    <View className="gap-1.5">
      <Text nativeID={id} variant="label">
        <ShownText value={label} />
      </Text>
      <TextInput
        accessibilityLabel={props.accessibilityLabel ?? shownLabel(label)}
        accessibilityLabelledBy={id}
        aria-invalid={error ? true : undefined}
        className={cn(
          'min-h-button rounded-3xl border-[1.5px] px-4 py-2.5 font-body text-body',
          'bg-input text-input-foreground dark:bg-input-dark dark:text-input-foreground-dark',
          error
            ? 'border-destructive dark:border-destructive-dark'
            : 'border-border dark:border-border-dark',
          className,
        )}
        // Not placeholderClassName, which does nothing on the web: the
        // placeholder there would take the text's own colour.
        placeholderTextColor={color('muted-foreground', scheme)}
        {...props}
      />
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
