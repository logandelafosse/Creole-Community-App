import { type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { View } from 'react-native';

import { cn } from '../cn';
import { Text } from './Text';

export type BadgeProps = {
  label: Shown;
  className?: string;
};

// A small pill that marks a row, such as New. Not a control: the row's own
// label carries its meaning for a screen reader.
export function Badge({ label, className }: BadgeProps) {
  return (
    <View
      className={cn(
        'rounded-full bg-accent-soft px-2.5 py-0.5 dark:bg-accent-soft-dark',
        className,
      )}
    >
      <Text variant="caption">
        <ShownText value={label} />
      </Text>
    </View>
  );
}
