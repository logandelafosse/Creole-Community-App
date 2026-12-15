import { cva, type VariantProps } from 'class-variance-authority';
import { Text as RNText, type TextProps as RNTextProps } from 'react-native';

import { cn } from '../cn';

// Headings use the heading font, everything else the body font. Each weight is
// its own font file, so pick bold with font-body-bold, never font-bold.
const text = cva('', {
  variants: {
    variant: {
      body: 'font-body text-body',
      display: 'font-heading text-display',
      heading: 'font-heading text-heading',
      title: 'font-heading text-title',
      label: 'font-body-bold text-label',
      caption: 'font-body text-caption',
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
