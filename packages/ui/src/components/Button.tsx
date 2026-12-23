import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { cva, type VariantProps } from 'class-variance-authority';
import { Pressable, type PressableProps } from 'react-native';

import { ariaState } from '../a11y';
import { cn } from '../cn';
import { softShadow } from '../tokens';
import { useOnCard } from './OnCard';
import { Text } from './Text';

// A pill. Pressed buttons shrink a little (docs/design/README.md).
const button = cva(
  'min-h-button min-w-11 flex-row items-center justify-center gap-2 rounded-full px-5 py-2 active:scale-[0.97]',
  {
    variants: {
      variant: {
        primary: 'bg-primary dark:bg-primary-dark',
        secondary: 'bg-card dark:bg-card-dark',
        // On a white card, where a secondary button would not show.
        muted: 'bg-muted dark:bg-muted-dark',
        accent: 'bg-accent dark:bg-accent-dark',
        destructive: 'bg-destructive-soft dark:bg-destructive-soft-dark',
        ghost: 'bg-transparent',
      },
      disabled: { true: 'opacity-50', false: '' },
    },
    defaultVariants: { variant: 'primary', disabled: false },
  },
);

const label = cva('text-center font-body-bold text-label', {
  variants: {
    variant: {
      primary: 'text-primary-foreground dark:text-primary-foreground-dark',
      secondary: 'text-foreground dark:text-foreground-dark',
      muted: 'text-foreground dark:text-foreground-dark',
      accent: 'text-accent-foreground dark:text-accent-foreground-dark',
      destructive: 'text-destructive dark:text-destructive-dark',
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
  variant: asked,
  disabled = false,
  className,
  accessibilityState,
  ...props
}: ButtonProps) {
  // A state the caller gives (a switch's checked, a menu's expanded) joins
  // disabled and goes out as aria-* props, which the web reads and React
  // Native turns into the accessibility state.
  const state = { ...accessibilityState, disabled };
  // On a white card a secondary button is lavender, without the shadow.
  const onCard = useOnCard();
  const variant = asked === 'secondary' && onCard ? 'muted' : asked;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? shownLabel(text)}
      disabled={disabled}
      className={cn(button({ variant, disabled }), className)}
      style={variant === 'secondary' ? softShadow : undefined}
      {...props}
      {...ariaState(state)}
    >
      <Text tone="inherit" className={label({ variant })}>
        <ShownText value={text} />
      </Text>
    </Pressable>
  );
}
