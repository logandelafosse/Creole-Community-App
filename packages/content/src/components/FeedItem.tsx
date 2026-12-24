import Ionicons from '@expo/vector-icons/Ionicons';
import { openExternal } from '@kv/kernel/native';
import {
  errorText,
  formatDate,
  shownMarked,
  shownText,
  t,
  term,
  type Shown,
} from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { color, softShadow } from '@kv/ui';
import { Avatar, Text, toggleA11y, useColorScheme } from '@kv/ui/native';
import { useState } from 'react';
import { Platform, Pressable, View, type AccessibilityActionEvent } from 'react-native';

import { CONTENT_LANGUAGE_KEYS, contentStatusKey, isContentLanguage, type Post } from '../index';
import { LinkPreviewCard } from './LinkPreviewCard';
import { PostPhotos } from './PostPhotos';

/**
 * Who wrote a feed item: a member, or a page (a source's page for subject
 * posts). `hidden` is a profile a moderator hid; a null name that is not
 * hidden is a member who set none.
 */
export type FeedItemAuthor = { kind: 'member' | 'page'; name: string | null; hidden: boolean };

export type FeedItemProps = {
  post: Post;
  /** A hidden profile shows a neutral label; a member with no name shows No name. */
  author: FeedItemAuthor;
  avatarUri?: string | null;
  /** The link for a photo, or null while it is not known (a sand frame shows). */
  photoUri?: (mediaId: string) => string | null;
  /** A photo's width over its height, or null while it is not known. */
  photoShape?: (mediaId: string) => number | null;
  /** For relative times; defaults to now. */
  now?: Date;
  /** Opens the post. Left out where the post is already open (its own screen): photos show whole there. */
  onOpen?: () => void;
  onToggleLike: () => void;
  onOpenAuthor?: () => void;
  /** Adds a More button: the app shows the post's menu (edit and delete, or report). */
  onMore?: () => void;
  /** Adds a Share button. Left out where the post may not be shared (a private group's). */
  onShare?: () => void;
  hideTitle?: boolean; // The screen shows the subject's title already.
};

// Subject posts come from source pages: gold for news and events (Jou Jòrdi),
// green for the library (Nouzòt), as the design's source badges.
const GOLD = {
  tint: 'bg-accent-soft dark:bg-accent-soft-dark',
  ink: 'text-foreground dark:text-foreground-dark',
};
const GREEN = {
  tint: 'bg-success-soft dark:bg-success-soft-dark',
  ink: 'text-success-ink dark:text-success-ink-dark',
};
const SUBJECTS = {
  article: { k: 'content.subject.article', ...GOLD },
  event: { k: 'content.subject.event', ...GOLD },
  resource: { k: 'content.subject.resource', ...GREEN },
} as const;

/** How long ago, as shown: minutes and hours for today's posts, then the day (and year). */
function age(createdAt: string, now: Date): Shown {
  const at = new Date(createdAt);
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000);
  if (minutes < 1) return term('content.time.now');
  if (minutes < 60) return term('content.time.minutes', { n: minutes });
  if (minutes < 24 * 60) return term('content.time.hours', { n: Math.floor(minutes / 60) });
  return formatDate(at, at.getFullYear() === now.getFullYear() ? 'monthDay' : 'date');
}

/** Minutes and hours ago for today's posts, then the day, with the year for a past year. */
export function ageText(createdAt: string, now: Date): string {
  return shownText(age(createdAt, now));
}

// An event or resource names its title; an article, its headline.
function subjectTitle(preview: unknown): string | null {
  if (!preview || typeof preview !== 'object') return null;
  const { title, headline } = preview as { title?: unknown; headline?: unknown };
  const text = typeof title === 'string' && title.trim() ? title : headline;
  return typeof text === 'string' && text.trim() ? text : null;
}

// The site a link really goes to. In https://bank.example:x@other.example the part
// before the @ is a user name, and a browser skips extra slashes before the site.
function host(url: string): string {
  const authority = /^https?:[/\\]*([^/?#\\]+)/i.exec(url)?.[1];
  if (!authority) return url;
  return authority.slice(authority.lastIndexOf('@') + 1).replace(/:\d*$/, '');
}

// The start of a text for the label, cut by characters, not UTF-16 units.
function start(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') : text;
}

/**
 * A post in a timeline, as one accessible element: a screen reader hears the
 * author, time, language, the start of the text, photos, link and counts, and
 * finds Like and Open profile among its actions.
 */
export function FeedItem({
  post,
  author,
  avatarUri,
  photoUri,
  photoShape,
  now,
  onOpen,
  onToggleLike,
  onOpenAuthor,
  onMore,
  onShare,
  hideTitle,
}: FeedItemProps) {
  const scheme = useColorScheme();
  const hidden = author.hidden;
  const name: Shown = hidden
    ? term('content.feedItem.unavailableAuthor')
    : (author.name ?? term('profile.noName'));
  const named = !hidden && author.name !== null;
  const nameText = shownText(name);
  const time = age(post.createdAt, now ?? new Date());
  const language: Shown = isContentLanguage(post.contentLanguage)
    ? term(CONTENT_LANGUAGE_KEYS[post.contentLanguage])
    : post.contentLanguage;
  const subject = post.subject ? SUBJECTS[post.subject.type] : null;
  const title = post.subject ? subjectTitle(post.subject.preview) : null;
  // The heart is the like: another kind of reaction leaves it empty and is
  // not counted on it.
  const liked = post.myReaction === 'like';
  const likes = post.reactions.like ?? 0;
  const status = post.mine ? contentStatusKey(post) : null;
  const canOpenAuthor = !!onOpenAuthor && !hidden;
  const likeLabel = t(liked ? 'content.feedItem.unlike' : 'content.feedItem.like');
  const textPart: Shown = title ?? post.text ?? term('content.feedItem.noText');

  // The label, sentence by sentence; catalog parts can carry the marker.
  const parts: Shown[] = [
    term('content.feedItem.summary', {
      author: nameText,
      time: shownText(time),
      language: shownText(language),
    }),
    ...(post.editedAt ? [term('content.feedItem.summaryEdited')] : []),
    ...(subject ? [term('content.feedItem.summarySubject', { subject: t(subject.k) })] : []),
    typeof textPart === 'string' ? start(textPart, 140) : textPart,
    ...(post.photoMediaIds.length
      ? [term('content.feedItem.summaryPhotos', { count: post.photoMediaIds.length })]
      : []),
    ...(post.linkUrl
      ? [
          post.linkTitle
            ? term('content.feedItem.summaryLinkTitle', {
                title: start(post.linkTitle, 140),
                host: host(post.linkUrl),
              })
            : term('content.feedItem.summaryLink', { host: host(post.linkUrl) }),
        ]
      : []),
    term('content.feedItem.summaryCounts', { likes, comments: post.commentCount }),
    ...(status ? [term(status)] : []),
  ];
  const marked = [name, time, language, ...parts].some(shownMarked);
  const summary = parts.map(shownText).join(' ');
  const label = marked ? `${summary} ${t('term.unchecked')}` : summary;
  const actions = [
    ...(onOpen ? [{ name: 'activate' }] : []),
    { name: 'like', label: likeLabel },
    ...(canOpenAuthor ? [{ name: 'author', label: t('content.feedItem.openAuthor') }] : []),
    ...(onMore ? [{ name: 'more', label: t('content.feedItem.more') }] : []),
    ...(onShare ? [{ name: 'share', label: t('content.feedItem.share') }] : []),
    ...(post.linkUrl ? [{ name: 'link', label: t('content.feedItem.openLink') }] : []),
  ];
  // In the phone's own browser. Kept with its post, as a list reuses this view for others.
  const [failed, setFailed] = useState<{ id: string; code: string } | null>(null);
  const openLink = async () => {
    if (!post.linkUrl) return;
    setFailed(null);
    const res = await openExternal(post.linkUrl);
    if (!res.ok) setFailed({ id: post.id, code: res.code });
  };
  const onAction = (e: AccessibilityActionEvent) => {
    const action = e.nativeEvent.actionName;
    if (action === 'activate') onOpen?.();
    else if (action === 'like') onToggleLike();
    else if (action === 'author' && canOpenAuthor) onOpenAuthor?.();
    else if (action === 'more') onMore?.();
    else if (action === 'share') onShare?.();
    else if (action === 'link') void openLink();
  };

  // On iOS and Android only the body is a screen-reader element; the author
  // row and the heart stay touchable for sight but are hidden from assistive
  // tech, and the body's actions do what they do. The web has no such actions
  // (react-native-web drops them), so there the buttons stay reachable and
  // only the parts the body already reads (pills, counts, names) are hidden.
  const silent = {
    'aria-hidden': true,
    accessibilityElementsHidden: true,
    importantForAccessibility: 'no-hide-descendants',
  } as const;
  const touchOnly = Platform.OS === 'web' ? {} : silent;

  const who = (
    <>
      {hidden ? (
        <View
          testID="feed-item-avatar-hidden"
          className="bg-muted dark:bg-muted-dark h-12 w-12 rounded-full"
        />
      ) : (
        <Avatar name={nameText} uri={avatarUri ?? undefined} />
      )}
      <View className="min-w-0 flex-1">
        <Text variant="label">
          <ShownText value={name} />
        </Text>
        <Text variant="caption" tone="muted">
          <ShownText value={time} />
          {post.editedAt ? (
            <>
              {' · '}
              <ShownText value={term('content.feedItem.edited')} />
            </>
          ) : null}
        </Text>
      </View>
    </>
  );

  const body = {
    testID: 'feed-item',
    accessible: true,
    accessibilityLabel: label,
    accessibilityActions: actions,
    onAccessibilityAction: onAction,
  };
  const content = (
    <>
      {title && !hideTitle ? <Text variant="title">{title}</Text> : null}
      {post.text ? <Text>{post.text}</Text> : null}
      <PostPhotos ids={post.photoMediaIds} uriOf={photoUri} shapeOf={photoShape} whole={!onOpen} />
      {/* A post that is only a link: its address here opens the post, and the card the page. */}
      {post.linkUrl && !post.text && !title && post.photoMediaIds.length === 0 ? (
        <Text
          tone="muted"
          // a11y-allow-line-cut: a link's address, up to 2,048 characters; the post's own screen shows it whole
          numberOfLines={onOpen ? 2 : undefined}
        >
          {post.linkUrl}
        </Text>
      ) : null}
      {status ? (
        <View className="rounded-row bg-muted dark:bg-muted-dark px-4 py-3">
          <Text variant="caption">
            <ShownText value={term(status)} />
          </Text>
        </View>
      ) : null}
    </>
  );

  return (
    <View className="rounded-card bg-card dark:bg-card-dark mx-3 gap-3 p-4" style={softShadow}>
      <View className="gap-3" {...touchOnly}>
        {subject ? (
          <View
            {...silent}
            testID="feed-item-subject"
            className={`self-start rounded-full px-3 py-0.5 ${subject.tint}`}
          >
            <Text variant="caption" tone="inherit" className={`font-body-bold ${subject.ink}`}>
              <ShownText value={term(subject.k)} />
            </Text>
          </View>
        ) : null}
        <View className="flex-row items-center gap-2.5">
          {canOpenAuthor ? (
            <Pressable
              testID="feed-item-author"
              accessibilityRole="button"
              accessibilityLabel={
                named
                  ? t('content.feedItem.openAuthorOf', { name: nameText })
                  : t('content.feedItem.openAuthor')
              }
              onPress={onOpenAuthor}
              className="min-h-11 min-w-11 flex-1 flex-row items-center gap-2.5"
              {...touchOnly}
            >
              {who}
            </Pressable>
          ) : (
            <View className="min-h-11 flex-1 flex-row items-center gap-2.5" {...silent}>
              {who}
            </View>
          )}
          <View
            className="bg-info-soft dark:bg-info-soft-dark rounded-full px-2.5 py-0.5"
            {...silent}
          >
            <Text
              variant="caption"
              tone="inherit"
              className="font-body-bold text-info-ink dark:text-info-ink-dark"
            >
              <ShownText value={language} />
            </Text>
          </View>
          {onMore ? (
            <Pressable
              testID="feed-item-more"
              accessibilityRole="button"
              accessibilityLabel={
                named
                  ? t('content.feedItem.moreOf', { name: nameText })
                  : t('content.feedItem.moreUnnamed')
              }
              onPress={onMore}
              className="active:bg-muted dark:active:bg-muted-dark min-h-11 min-w-11 items-center justify-center rounded-full"
              {...touchOnly}
            >
              <Ionicons name="ellipsis-horizontal" size={24} color={color('foreground', scheme)} />
            </Pressable>
          ) : null}
        </View>
      </View>
      {onOpen ? (
        <Pressable
          {...body}
          accessibilityRole="button"
          onPress={onOpen}
          className="min-h-touch min-w-touch gap-3"
        >
          {content}
        </Pressable>
      ) : (
        // On the post's own screen the body only reads: no button role.
        <View {...body} className="gap-3">
          {content}
        </View>
      )}
      {post.linkUrl ? (
        <View {...touchOnly}>
          <Pressable
            testID="feed-item-link"
            // Not `link`: on the web that role leaves the Enter key to a real <a href>.
            accessibilityRole="button"
            accessibilityLabel={t('content.feedItem.openLinkTo', {
              page: post.linkTitle ? start(post.linkTitle, 140) : host(post.linkUrl),
            })}
            onPress={() => void openLink()}
            className="min-h-11 w-full active:scale-[0.97]"
            {...touchOnly}
          >
            <LinkPreviewCard
              inset
              whole={!onOpen}
              preview={{
                url: post.linkUrl,
                title: post.linkTitle,
                imageUrl: null,
                siteName: host(post.linkUrl),
              }}
            />
          </Pressable>
        </View>
      ) : null}
      {failed?.id === post.id ? (
        <Text tone="destructive" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {errorText(failed.code)}
        </Text>
      ) : null}
      <View className="-mx-1.5 flex-row items-center gap-1" {...touchOnly}>
        <Pressable
          testID="feed-item-like"
          {...toggleA11y(liked)}
          accessibilityLabel={t(liked ? 'content.feedItem.unlikeOf' : 'content.feedItem.likeOf', {
            name: nameText,
          })}
          onPress={onToggleLike}
          className={`min-h-11 min-w-11 flex-row items-center gap-1.5 rounded-full px-3 ${
            liked ? 'bg-destructive-soft dark:bg-destructive-soft-dark' : ''
          }`}
          {...touchOnly}
        >
          <Ionicons
            name={liked ? 'heart' : 'heart-outline'}
            size={22}
            color={color(liked ? 'destructive' : 'foreground', scheme)}
          />
          <Text variant="label" tone={liked ? 'destructive' : 'default'} testID="feed-item-likes">
            {likes}
          </Text>
        </Pressable>
        <View className="min-h-11 flex-row items-center gap-1.5 px-3" {...silent}>
          <Ionicons name="chatbubble-outline" size={22} color={color('foreground', scheme)} />
          <Text variant="label" testID="feed-item-comments">
            {post.commentCount}
          </Text>
        </View>
        {onShare ? (
          <Pressable
            testID="feed-item-share"
            accessibilityRole="button"
            accessibilityLabel={
              named
                ? t('content.feedItem.shareOf', { name: nameText })
                : t('content.feedItem.shareUnnamed')
            }
            onPress={onShare}
            className="active:bg-muted dark:active:bg-muted-dark ml-auto min-h-11 min-w-11 items-center justify-center rounded-full"
            {...touchOnly}
          >
            <Ionicons name="share-outline" size={22} color={color('foreground', scheme)} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
