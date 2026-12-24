import { t } from '@kv/localization';
import { softShadow, cn, color } from '@kv/ui';
import { Text, useColorScheme } from '@kv/ui/native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Platform, Pressable, View } from 'react-native';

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
  const scheme = useColorScheme();
  // The web has no long press for a keyboard and drops screen-reader actions, so
  // there a visible More button is the way to report (#166).
  const more = Platform.OS === 'web' && onReport && !m.mine;
  const ink = m.mine ? 'text-primary-foreground dark:text-primary-foreground-dark' : undefined;
  const bubble = (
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
        'rounded-card min-h-11 min-w-11 gap-1 px-4 py-2.5',
        // With the More button the wrapper holds the 85%, so the bubble shrinks inside it.
        more ? 'shrink' : 'max-w-[85%]',
        m.mine ? 'bg-primary dark:bg-primary-dark' : 'bg-card dark:bg-card-dark',
        !more && (m.mine ? 'self-end' : 'self-start'),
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
  if (!more) return bubble;
  return (
    <View className="max-w-[85%] flex-row items-center gap-1 self-start">
      {bubble}
      <Pressable
        testID={`message-${m.id}-more`}
        accessibilityRole="button"
        accessibilityLabel={t('messaging.thread.reportFrom', { name: author })}
        onPress={onReport}
        className="active:bg-muted dark:active:bg-muted-dark min-h-11 min-w-11 items-center justify-center rounded-full"
      >
        <Ionicons name="ellipsis-horizontal" size={24} color={color('foreground', scheme)} />
      </Pressable>
    </View>
  );
}
