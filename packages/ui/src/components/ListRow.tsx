import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { cn } from '../cn';
import { Text } from './Text';

export type ListRowProps = {
  title: Shown;
  subtitle?: Shown;
  leading?: ReactNode;
  trailing?: ReactNode;
  onPress?: () => void;
  /** Overrides the accessible name; defaults to title and subtitle. */
  accessibilityLabel?: string;
  className?: string;
};

export function ListRow({
  title,
  subtitle,
  leading,
  trailing,
  onPress,
  accessibilityLabel,
  className,
}: ListRowProps) {
  const body = (
    <>
      {leading}
      <View className="flex-1 gap-0.5">
        <Text>
          <ShownText value={title} />
        </Text>
        {subtitle ? (
          <Text variant="caption" tone="muted">
            <ShownText value={subtitle} />
          </Text>
        ) : null}
      </View>
      {trailing}
    </>
  );
  const classes = cn('min-h-11 w-full flex-row items-center gap-3 px-4 py-3', className);
  const name =
    accessibilityLabel ??
    [title, subtitle]
      .filter((part): part is Shown => Boolean(part))
      .map(shownLabel)
      .join(', ');
  if (!onPress) {
    return (
      <View className={classes} accessible accessibilityLabel={name}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      onPress={onPress}
      className={cn(classes, 'active:bg-muted dark:active:bg-muted-dark')}
    >
      {body}
    </Pressable>
  );
}
