import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { View } from 'react-native';

import { cn } from '../cn';
import { Button } from './Button';
import { Text } from './Text';

type Action = { label: Shown; onPress: () => void };

export type EmptyStateProps = {
  title: Shown;
  body?: Shown;
  action?: Action;
  className?: string;
};

// No illustrations (design direction): text and an optional action only.
export function EmptyState({ title, body, action, className }: EmptyStateProps) {
  return (
    <View className={cn('items-center gap-2 px-6 py-10', className)}>
      <Text
        variant="title"
        accessibilityRole="header"
        className="text-center"
        accessibilityLabel={shownLabel(title)}
      >
        <ShownText value={title} />
      </Text>
      {body ? (
        <Text tone="muted" className="text-center" accessibilityLabel={shownLabel(body)}>
          <ShownText value={body} />
        </Text>
      ) : null}
      {action ? <Button className="mt-2" label={action.label} onPress={action.onPress} /> : null}
    </View>
  );
}

export type ErrorStateProps = {
  title: Shown;
  body?: Shown;
  retryLabel: Shown;
  onRetry: () => void;
  className?: string;
};

export function ErrorState({ title, body, retryLabel, onRetry, className }: ErrorStateProps) {
  return (
    <View className={cn('items-center gap-2 px-6 py-10', className)}>
      <Text
        variant="title"
        accessibilityRole="alert"
        className="text-center"
        accessibilityLabel={shownLabel(title)}
      >
        <ShownText value={title} />
      </Text>
      {body ? (
        <Text tone="muted" className="text-center" accessibilityLabel={shownLabel(body)}>
          <ShownText value={body} />
        </Text>
      ) : null}
      <Button className="mt-2" label={retryLabel} onPress={onRetry} />
    </View>
  );
}
