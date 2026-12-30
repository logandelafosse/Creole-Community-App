import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { ariaState } from '../a11y';
import { cn } from '../cn';
import { softShadow } from '../tokens';
import { Text } from './Text';

export type ListRowProps = {
  title: Shown;
  subtitle?: Shown;
  /** More lines under the subtitle, in kit Text. Give an accessibilityLabel that says them. */
  details?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
  onPress?: () => void;
  /** A row that is a control but can't be used now: still a button to a screen reader, marked disabled, and not pressable. */
  disabled?: boolean;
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
  details,
  leading,
  trailing,
  onPress,
  disabled = false,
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
        {details}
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
  if (disabled) {
    return (
      <Pressable
        testID={testID}
        disabled
        accessibilityRole="button"
        accessibilityLabel={name}
        {...ariaState({ disabled: true })}
        style={style}
        className={classes}
      >
        {body}
      </Pressable>
    );
  }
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
