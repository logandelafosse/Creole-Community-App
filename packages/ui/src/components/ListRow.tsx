import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { cn } from '../cn';
import { softShadow } from '../tokens';
import { Text } from './Text';

export type ListRowProps = {
  title: Shown;
  subtitle?: Shown;
  leading?: ReactNode;
  trailing?: ReactNode;
  onPress?: () => void;
  /** plain inside a card (default); card for a free-standing white row in a list. */
  variant?: 'plain' | 'card';
  /** Overrides the accessible name; defaults to title and subtitle. */
  accessibilityLabel?: string;
  className?: string;
  testID?: string;
};

export function ListRow({
  title,
  subtitle,
  leading,
  trailing,
  onPress,
  variant = 'plain',
  accessibilityLabel,
  className,
  testID,
}: ListRowProps) {
  const body = (
    <>
      {leading}
      <View className="flex-1 gap-0.5">
        <Text variant="label">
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
  const card = variant === 'card';
  const classes = cn(
    'min-h-11 w-full flex-row items-center gap-3 rounded-row px-4 py-3',
    card && 'min-h-16 bg-card dark:bg-card-dark',
    className,
  );
  const style = card ? softShadow : undefined;
  const name =
    accessibilityLabel ??
    [title, subtitle]
      .filter((part): part is Shown => Boolean(part))
      .map(shownLabel)
      .join(', ');
  if (!onPress) {
    return (
      <View testID={testID} className={classes} style={style} accessible accessibilityLabel={name}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={name}
      onPress={onPress}
      style={style}
      className={cn(classes, 'active:bg-muted dark:active:bg-muted-dark')}
    >
      {body}
    </Pressable>
  );
}
