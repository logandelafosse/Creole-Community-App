import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { createContext, useContext, type ReactNode } from 'react';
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
  /**
   * A part of a screen (a section, a card), not the screen itself: the second
   * action a layout gives is left off, as it is about the screen.
   */
  inline?: boolean;
  className?: string;
};

// A second action under every ErrorState below, such as the app's "Tell the
// team what happened". Set once at a layout, so ErrorState call sites don't
// change. The element draws its own button, or nothing; each ErrorState
// mounts its own copy, so its hooks run there.
const SecondAction = createContext<ReactNode>(null);

export type ErrorStateActionProps = { action: ReactNode; children: ReactNode };

/** Gives the ErrorStates below a second action; null turns one from further up off. */
export function ErrorStateAction({ action, children }: ErrorStateActionProps) {
  return <SecondAction.Provider value={action}>{children}</SecondAction.Provider>;
}

export function ErrorState({
  title,
  body,
  retryLabel,
  onRetry,
  inline = false,
  className,
}: ErrorStateProps) {
  const second = useContext(SecondAction);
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
      {inline ? null : second}
    </View>
  );
}
