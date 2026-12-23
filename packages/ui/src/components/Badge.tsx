import { type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { View } from 'react-native';

import { cn } from '../cn';
import { Text } from './Text';

export type BadgeProps = {
  label: Shown;
  /** soft (default) marks a row, such as New; strong is a count that waits on the member. */
  tone?: 'soft' | 'strong';
  className?: string;
};

// A small pill that marks a row, such as New. Not a control: the row's own
// label carries its meaning for a screen reader.
export function Badge({ label, tone = 'soft', className }: BadgeProps) {
  const strong = tone === 'strong';
  return (
    <View
      className={cn(
        'rounded-full bg-accent-soft px-2.5 py-0.5 dark:bg-accent-soft-dark',
        strong && 'min-w-7 items-center bg-accent dark:bg-accent-dark',
        className,
      )}
    >
      <Text
        variant={strong ? 'label' : 'caption'}
        tone={strong ? 'inherit' : 'default'}
        className={strong ? 'text-accent-foreground dark:text-accent-foreground-dark' : undefined}
      >
        <ShownText value={label} />
      </Text>
    </View>
  );
}
