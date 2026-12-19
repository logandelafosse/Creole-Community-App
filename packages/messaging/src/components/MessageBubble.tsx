import { t } from '@kv/localization';
import { softShadow, cn } from '@kv/ui';
import { Text } from '@kv/ui/native';
import { Pressable } from 'react-native';

import type { Message } from '../index';
import { when } from './when';

export type MessageBubbleProps = {
  message: Message;
  /** Who wrote it, as the screen reader says it: "You" or their name. */
  author: string;
  /** Show the author's name above the text (a group chat's first in a run). */
  showAuthor?: boolean;
  /** Someone else's message can be reported: long press, or the screen reader's action. */
  onReport?: () => void;
};

/** One message: mine blue on the right, theirs white on the left (docs/design). */
export function MessageBubble({ message: m, author, showAuthor, onReport }: MessageBubbleProps) {
  const time = when(m.createdAt);
  const held = m.held ? t('messaging.thread.held') : null;
  const label = t('messaging.thread.label', { author, text: m.text, time });
  const ink = m.mine ? 'text-primary-foreground dark:text-primary-foreground-dark' : undefined;
  return (
    <Pressable
      testID={`message-${m.id}`}
      // A message is read as text, not a button; reporting is its long press
      // or the screen reader's action. The web gives text no role.
      accessibilityRole="text"
      accessible
      accessibilityLabel={held ? `${label}. ${held}` : label}
      accessibilityActions={
        onReport ? [{ name: 'report', label: t('messaging.thread.report') }] : undefined
      }
      onAccessibilityAction={(e) => e.nativeEvent.actionName === 'report' && onReport?.()}
      onLongPress={onReport}
      style={m.mine ? undefined : softShadow}
      className={cn(
        'rounded-card min-h-11 min-w-11 max-w-[85%] gap-1 px-4 py-2.5',
        m.mine
          ? 'bg-primary dark:bg-primary-dark self-end'
          : 'bg-card dark:bg-card-dark self-start',
      )}
    >
      {showAuthor ? (
        <Text variant="label" tone="muted">
          {author}
        </Text>
      ) : null}
      <Text tone={m.mine ? 'inherit' : 'default'} className={ink}>
        {m.text}
      </Text>
      <Text variant="caption" tone={m.mine ? 'inherit' : 'muted'} className={ink}>
        {held ? `${time} · ${held}` : time}
      </Text>
    </Pressable>
  );
}
