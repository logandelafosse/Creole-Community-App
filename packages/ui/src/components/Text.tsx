import { cva, type VariantProps } from 'class-variance-authority';
import { Text as RNText, type TextProps as RNTextProps } from 'react-native';

import { cn } from '../cn';

const text = cva('', {
  variants: {
    variant: {
      body: 'text-base leading-6',
      title: 'text-xl font-semibold leading-7',
      heading: 'text-2xl font-bold leading-8',
      label: 'text-sm font-medium leading-5',
      caption: 'text-sm leading-5',
    },
    tone: {
      default: 'text-foreground dark:text-foreground-dark',
      muted: 'text-muted-foreground dark:text-muted-foreground-dark',
      primary: 'text-primary dark:text-primary-dark',
      destructive: 'text-destructive dark:text-destructive-dark',
      inherit: '',
    },
  },
  defaultVariants: { variant: 'body', tone: 'default' },
});

// Text always follows the phone's text size: font scaling cannot be turned off
// or capped here, and text has no fixed height.
export type TextProps = Omit<RNTextProps, 'allowFontScaling' | 'maxFontSizeMultiplier'> &
  VariantProps<typeof text> & { className?: string };

export function Text({ variant, tone, className, ...props }: TextProps) {
  return <RNText className={cn(text({ variant, tone }), className)} {...props} />;
}
