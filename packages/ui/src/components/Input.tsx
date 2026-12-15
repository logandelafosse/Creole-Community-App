import { useId } from 'react';
import { TextInput, View, type TextInputProps } from 'react-native';

import { cn } from '../cn';
import { Text } from './Text';

export type InputProps = Omit<TextInputProps, 'allowFontScaling' | 'maxFontSizeMultiplier'> & {
  /** Visible label, already translated. Also the accessible name. */
  label: string;
  /** Error message, already translated. Announced to screen readers. */
  error?: string;
  className?: string;
};

export function Input({ label, error, className, ...props }: InputProps) {
  const id = useId();
  return (
    <View className="gap-1.5">
      <Text nativeID={id} variant="label">
        {label}
      </Text>
      <TextInput
        accessibilityLabel={props.accessibilityLabel ?? label}
        accessibilityLabelledBy={id}
        aria-invalid={error ? true : undefined}
        className={cn(
          'min-h-11 rounded-lg border px-3 py-2.5 text-base',
          'bg-input text-input-foreground dark:bg-input-dark dark:text-input-foreground-dark',
          error
            ? 'border-destructive dark:border-destructive-dark'
            : 'border-border dark:border-border-dark',
          className,
        )}
        placeholderClassName="text-muted-foreground dark:text-muted-foreground-dark"
        {...props}
      />
      {error ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          variant="caption"
          tone="destructive"
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}
