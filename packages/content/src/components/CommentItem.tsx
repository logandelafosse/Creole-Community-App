import Ionicons from '@expo/vector-icons/Ionicons';
import { shownText, t, term, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { color, softShadow } from '@kv/ui';
import { Avatar, Text } from '@kv/ui/native';
import { Pressable, useColorScheme, View } from 'react-native';

import { contentStatusKey, type Comment } from '../index';
import { ageText } from './FeedItem';

export type CommentItemProps = {
  /** A hidden profile shows a neutral label; a member with no name shows No name. */
  comment: Comment;
  avatarUri?: string | null;
  /** For relative times; defaults to now. */
  now?: Date;
  onToggleLike: () => void;
  /** Adds a More button for the comment's menu: delete for my own, report for others'. */
  onMore?: () => void;
  onOpenAuthor?: () => void;
};

/**
 * A comment under a post, as a white row: who wrote it and when, the text,
 * the held note on my own held comment, the heart and a More button. Each
 * control is its own named button; the text reads as plain text.
 */
export function CommentItem({
  comment,
  avatarUri,
  now,
  onToggleLike,
  onMore,
  onOpenAuthor,
}: CommentItemProps) {
  const scheme = useColorScheme();
  const { hidden, name: authorName } = comment.author;
  const name: Shown = hidden
    ? term('content.feedItem.unavailableAuthor')
    : (authorName ?? term('profile.noName'));
  const named = !hidden && authorName !== null;
  const nameText = shownText(name);
  const liked = comment.myReaction === 'like';
  const likes = comment.reactions.like ?? 0;
  const status = comment.mine ? contentStatusKey(comment) : null;
  const canOpenAuthor = !!onOpenAuthor && !hidden;

  const who = (
    <>
      {hidden ? (
        <View
          testID="comment-item-avatar-hidden"
          className="bg-muted dark:bg-muted-dark h-8 w-8 rounded-full"
        />
      ) : (
        <Avatar name={nameText} uri={avatarUri ?? undefined} size="sm" />
      )}
      <View className="min-w-0 flex-1">
        <Text variant="label">
          <ShownText value={name} />
        </Text>
        <Text variant="caption" tone="muted">
          {ageText(comment.createdAt, now ?? new Date())}
        </Text>
      </View>
    </>
  );

  return (
    <View
      testID="comment-item"
      className="rounded-row bg-card dark:bg-card-dark mx-3 gap-2 px-3.5 py-3"
      style={softShadow}
    >
      <View className="flex-row items-center gap-2.5">
        {canOpenAuthor ? (
          <Pressable
            testID="comment-item-author"
            accessibilityRole="button"
            accessibilityLabel={
              named
                ? t('content.feedItem.openAuthorOf', { name: nameText })
                : t('content.feedItem.openAuthor')
            }
            onPress={onOpenAuthor}
            className="min-h-11 min-w-11 flex-1 flex-row items-center gap-2.5"
          >
            {who}
          </Pressable>
        ) : (
          <View className="min-h-11 flex-1 flex-row items-center gap-2.5">{who}</View>
        )}
        {onMore ? (
          <Pressable
            testID="comment-item-more"
            accessibilityRole="button"
            accessibilityLabel={
              named
                ? t('content.comment.moreOf', { name: nameText })
                : t('content.comment.moreUnnamed')
            }
            onPress={onMore}
            className="active:bg-muted dark:active:bg-muted-dark min-h-11 min-w-11 items-center justify-center rounded-full"
          >
            <Ionicons name="ellipsis-horizontal" size={22} color={color('foreground', scheme)} />
          </Pressable>
        ) : null}
      </View>
      <Text>{comment.text}</Text>
      {status ? (
        <View className="rounded-row bg-muted dark:bg-muted-dark px-4 py-3">
          <Text variant="caption">
            <ShownText value={term(status)} />
          </Text>
        </View>
      ) : null}
      <Pressable
        testID="comment-item-like"
        accessibilityRole="togglebutton"
        accessibilityLabel={`${
          named
            ? t(liked ? 'content.comment.unlikeOf' : 'content.comment.likeOf', { name: nameText })
            : t(liked ? 'content.comment.unlikeUnnamed' : 'content.comment.likeUnnamed')
        }. ${t('content.comment.likes', { count: likes })}`}
        accessibilityState={{ checked: liked }}
        onPress={onToggleLike}
        className={`-mx-1.5 min-h-11 min-w-11 flex-row items-center gap-1.5 self-start rounded-full px-3 ${
          liked ? 'bg-destructive-soft dark:bg-destructive-soft-dark' : ''
        }`}
      >
        <Ionicons
          name={liked ? 'heart' : 'heart-outline'}
          size={20}
          color={color(liked ? 'destructive' : 'foreground', scheme)}
        />
        <Text variant="label" tone={liked ? 'destructive' : 'default'} testID="comment-item-likes">
          {likes}
        </Text>
      </Pressable>
    </View>
  );
}
