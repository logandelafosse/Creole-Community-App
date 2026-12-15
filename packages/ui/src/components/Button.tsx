import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { cva, type VariantProps } from 'class-variance-authority';
import { Pressable, type PressableProps } from 'react-native';

import { cn } from '../cn';
import { Text } from './Text';

const button = cva(
  'min-h-11 min-w-11 flex-row items-center justify-center rounded-lg px-4 py-2.5 active:opacity-80',
  {
    variants: {
      variant: {
        primary: 'bg-primary dark:bg-primary-dark',
        secondary:
          'border border-border bg-background dark:border-border-dark dark:bg-background-dark',
        destructive: 'bg-destructive dark:bg-destructive-dark',
        ghost: 'bg-transparent',
      },
      disabled: { true: 'opacity-50', false: '' },
    },
    defaultVariants: { variant: 'primary', disabled: false },
  },
);

const label = cva('text-center text-base font-semibold', {
  variants: {
    variant: {
      primary: 'text-primary-foreground dark:text-primary-foreground-dark',
      secondary: 'text-foreground dark:text-foreground-dark',
      destructive: 'text-destructive-foreground dark:text-destructive-foreground-dark',
      ghost: 'text-primary dark:text-primary-dark',
    },
  },
  defaultVariants: { variant: 'primary' },
});

export type ButtonProps = Omit<PressableProps, 'children' | 'disabled'> &
  Omit<VariantProps<typeof button>, 'disabled'> & {
    /** Visible text: term('key') for catalog text, or a string made from data. Also the accessible name. */
    label: Shown;
    disabled?: boolean;
    className?: string;
  };

export function Button({
  label: text,
  variant,
  disabled = false,
  className,
  ...props
}: ButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? shownLabel(text)}
      accessibilityState={{ disabled }}
      disabled={disabled}
      className={cn(button({ variant, disabled }), className)}
      {...props}
    >
      <Text tone="inherit" className={label({ variant })}>
        <ShownText value={text} />
      </Text>
    </Pressable>
  );
}
