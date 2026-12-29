// The post screen (K54): the post, its comments and a comment box. The
// author's menu edits or deletes the post or their comment; anyone else can
// report, and the group's organizers can hide (K89). A post that is gone, or
// in a private group the caller isn't in, shows that instead (the group's
// card, with Join). Share (K61) opens the share sheet with the post's link;
// a private group's post has no Share, and none has one while SHARE_LINKS_ON
// is off.
// An article's post (K76), opened from its card on a phone, is the publisher's
// page with our bars (ArticleReader), its comments in a sheet. Opened another
// way (a notification), on the web, or once withdrawn, it is the article's
// preview, above the post and its comments. An event's post (K83) is the
// event's screen: the event, Going and Add to calendar, above the same. The
// organizer changes or cancels the event there, not its post; once it is
// cancelled or over, the post's menu offers Delete.
import { CommentItem, FeedItem, shareOut } from '@kv/content/native';
import { isOver, type CommunityEvent } from '@kv/events';
import { EventDetail } from '@kv/events/native';
import { SHARE_LINKS_ON, type Client } from '@kv/kernel';
import { errorText, shownLabel, shownText, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { HideSheet, ReportSheet } from '@kv/moderation/native';
import { ArticlePreview } from '@kv/sources/native';
import { softShadow } from '@kv/ui';
import { Button, EmptyState, ErrorState, Input, ScreenTop, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  RefreshControl,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ActingAsChips, useActingAs } from './ActingAs';
import { ArticlePage } from './ArticlePage';
import { ArticleReader } from './ArticleReader';
import { DeleteConfirm, EditPostSheet, ItemMenu, type MenuTarget } from './PostSheets';
import { clearTap, isTapped } from './cardTap';
import { canShowInside } from './pageLink';
import { PrivateGroupCard } from './PrivateGroupCard';
import { markPostRemoved } from './removed';
import { useStory } from './shownPost';
import { useOrganizer } from './useOrganizer';
import { usePostDetail } from './usePostDetail';

import { useMediaUrls, usePhotoShapes } from '@/media/avatars';
import { usePostPhotoUrls } from '@/media/postPhotos';

type Nav = {
  onBack: () => void;
  onOpenAuthor: (actorId: string) => void;
  /** The post was deleted: leave its screen. */
  onDeleted: () => void;
  /** An event post: open its edit screen (organizers only see the button). */
  onEditEvent?: (eventId: string) => void;
};

type Props = Nav & {
  client: Client | null;
  postId: string;
};
type Subject = 'article' | 'event' | null;
/** `page`: an article's page, which has its own top bar. */
type Shows = Subject | 'page';
type DetailProps = Props & { client: Client; onShows: (shows: Shows) => void };

const Separator = () => <View className="h-2" />;

const TITLES = {
  article: 'screens.article.title',
  event: 'screens.event.title',
  post: 'screens.post.title',
} as const;

/** The post screen's top bar: Back and the screen's name. */
export function Header({ onBack, subject }: Pick<Nav, 'onBack'> & { subject: Subject }) {
  return (
    <ScreenTop
      title={term(TITLES[subject ?? 'post'])}
      onBack={onBack}
      backLabel={term('screens.post.back')}
      backTestID="post-back"
    />
  );
}

function Detail({
  client,
  postId,
  onBack,
  onOpenAuthor: openAuthor,
  onDeleted,
  onEditEvent,
  onShows,
}: DetailProps) {
  const d = usePostDetail(client, postId);
  const type = d.state.kind === 'ready' ? d.state.post.subject?.type : null;
  const subject: Subject = type === 'article' || type === 'event' ? type : null;
  const story = useStory(d.state.kind === 'ready' ? d.state.post : null);
  const [reading, setReading] = useState(() => isTapped(postId));
  useEffect(clearTap, []);
  const [talkOpen, setTalkOpen] = useState(false);
  const hasPage =
    !!ArticlePage && !!story && !story.article.withdrawn && canShowInside(story.shown.url);
  const shows: Shows = hasPage && reading ? 'page' : subject;
  useEffect(() => onShows(shows), [shows, onShows]);
  const actingAs = useActingAs(client);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  // Set at once on Send, so a second press before the screen draws is ignored.
  const busy = useRef(false);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [confirm, setConfirm] = useState<MenuTarget | null>(null);
  const [report, setReport] = useState<MenuTarget | null>(null);
  const [hiding, setHiding] = useState<MenuTarget | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // An event post's event, as its card shows it: the post's own copy of the state is
  // read once, and is behind right after Cancel event.
  const [event, setEvent] = useState<CommunityEvent | null>(null);
  // What the last share said: the link was copied (web), or why it failed.
  const [shared, setShared] = useState<{ copied: true } | { error: string } | null>(null);
  const sharing = useRef(false);

  const ready = d.state.kind === 'ready' ? d.state : null;
  const organizer = useOrganizer(client, ready?.post.groupId ?? null);
  const avatarIds = ready
    ? [ready.post.author, ...ready.comments.map((c) => c.author)].map((a) => a.avatarMediaId)
    : [];
  const avatar = useMediaUrls(client, avatarIds, 'thumb');
  const photo = usePostPhotoUrls(client, ready?.post.photoMediaIds ?? [], 'feed');
  const photoShape = usePhotoShapes(client, ready?.post.photoMediaIds ?? []);
  const avatarOf = (media: string | null) => (media ? avatar(media) : null);

  if (d.state.kind === 'loading') {
    return <ActivityIndicator className="py-10" accessibilityLabel={t('app.loading')} />;
  }
  if (d.state.kind === 'error') {
    return (
      <ErrorState
        title={errorText(d.state.code)}
        retryLabel={term('app.error.retry')}
        onRetry={d.retry}
      />
    );
  }
  if (d.state.kind === 'gone') {
    return (
      <EmptyState
        title={term('screens.post.goneTitle')}
        body={term('screens.post.goneBody')}
        action={{ label: term('screens.post.back'), onPress: onBack }}
      />
    );
  }
  if (d.state.kind === 'private_group') {
    return (
      <View className="px-4 pt-2">
        <PrivateGroupCard client={client} groupId={d.state.groupId} onJoined={d.retry} />
      </View>
    );
  }

  const { comments, next, shareable } = d.state;
  const post = story?.post ?? d.state.post;
  const publisher = shownText(post.author.name ?? term('profile.noName'));
  // The sheet would stay over the screen that opens.
  const onOpenAuthor = (actorId: string) => {
    setTalkOpen(false);
    openAuthor(actorId);
  };

  const share = async () => {
    if (sharing.current) return;
    sharing.current = true;
    setShared(null);
    const res = await shareOut(client, post.id);
    sharing.current = false;
    if (!res.ok) setShared({ error: res.code });
    else if (res.value === 'copied') setShared({ copied: true });
  };
  const postAuthor = post.author;
  // My event's post has no menu while the event is on: the event's card changes it and
  // calls it off, and the server refuses both on the post itself.
  const ended =
    event !== null &&
    event.id === post.subject?.id &&
    (event.state === 'cancelled' || isOver(event));
  const hasMenu = !post.mine || subject !== 'event' || ended;
  const menuMine =
    menu?.type === 'post' ? post.mine : !!comments.find((c) => c.id === menu?.id)?.mine;

  const send = async () => {
    const text = draft.trim();
    const as = actingAs.chosen;
    if (!text || !as || busy.current) return;
    busy.current = true;
    setSending(true);
    const done = await d.addComment(text, as);
    busy.current = false;
    setSending(false);
    if (done) setDraft('');
  };

  const confirmDelete = async () => {
    const target = confirm;
    if (!target) return;
    if (target.type === 'comment') {
      setConfirm(null);
      void d.deleteComment(target.id);
      return;
    }
    setDeleting(true);
    const done = await d.deletePost();
    setDeleting(false);
    setConfirm(null);
    if (done) {
      markPostRemoved(post.id);
      onDeleted();
    }
  };

  const hidden = () => {
    const target = hiding;
    setHiding(null);
    if (target?.type === 'comment') return void d.refresh();
    markPostRemoved(post.id);
    onDeleted();
  };

  const onShare = SHARE_LINKS_ON && shareable ? () => void share() : undefined;
  const onMore = hasMenu ? () => setMenu({ type: 'post' }) : undefined;
  const likePost = () => void d.toggleLike({ type: 'post', id: post.id });

  // What the last share or action said.
  const notice = (
    <>
      {shared ? (
        <Text
          tone={'error' in shared ? 'destructive' : 'muted'}
          accessibilityRole="alert"
          className="px-4"
        >
          {'error' in shared ? (
            errorText(shared.error)
          ) : (
            <ShownText value={term('screens.post.linkCopied')} />
          )}
        </Text>
      ) : null}
      {d.actionError ? (
        <Text tone="destructive" accessibilityRole="alert" className="px-4">
          {errorText(d.actionError)}
        </Text>
      ) : null}
    </>
  );

  const heading = term(story ? 'screens.article.talk' : 'screens.post.comments');
  const header = (
    <View className="gap-3 pb-3">
      {story ? (
        <ArticlePreview
          client={client}
          article={story.article}
          shown={story.shown}
          onLanguage={story.setLanguage}
          publisher={publisher}
          onRead={hasPage ? () => setReading(true) : undefined}
        />
      ) : null}
      {post.subject?.type === 'event' ? (
        <EventDetail
          client={client}
          eventId={post.subject.id}
          onOpenOrganizer={onOpenAuthor}
          onEdit={onEditEvent}
          onEvent={setEvent}
        />
      ) : null}
      <FeedItem
        post={post}
        author={postAuthor}
        avatarUri={avatarOf(postAuthor.avatarMediaId)}
        photoUri={photo}
        photoShape={photoShape}
        onToggleLike={likePost}
        onOpenAuthor={() => onOpenAuthor(post.authorActorId)}
        onMore={onMore}
        onShare={onShare}
        hideTitle={subject !== null}
      />
      {notice}
      <Text
        variant="title"
        accessibilityRole="header"
        accessibilityLabel={shownLabel(heading)}
        className="px-4"
      >
        <ShownText value={heading} />
      </Text>
      {story ? (
        <Text tone="muted" className="px-4">
          <ShownText value={term('screens.article.talkNote', { publisher })} />
        </Text>
      ) : null}
    </View>
  );

  const footer = d.moreError ? (
    <View testID="comments-more-error" className="items-center gap-2 px-6 py-4">
      <Text tone="destructive" accessibilityRole="alert" className="text-center">
        {errorText(d.moreError)}
      </Text>
      <Button
        variant="secondary"
        label={term('app.error.retry')}
        onPress={() => void d.loadMore()}
      />
    </View>
  ) : next ? (
    <View className="items-center px-4 py-3">
      <Button
        testID="comments-more"
        variant="secondary"
        label={term('screens.post.moreComments')}
        disabled={d.loadingMore}
        onPress={() => void d.loadMore()}
      />
    </View>
  ) : undefined;

  const canSend = draft.trim() !== '' && !!actingAs.chosen && !sending;

  const talk = (
    <>
      <FlatList
        testID="post-comments"
        data={comments}
        keyExtractor={(c) => c.id}
        renderItem={({ item }) => (
          <CommentItem
            comment={item}
            avatarUri={avatarOf(item.author.avatarMediaId)}
            onToggleLike={() => void d.toggleLike({ type: 'comment', id: item.id })}
            onMore={() => setMenu({ type: 'comment', id: item.id })}
            onOpenAuthor={() => onOpenAuthor(item.authorActorId)}
          />
        )}
        ItemSeparatorComponent={Separator}
        ListHeaderComponent={shows === 'page' ? undefined : header}
        ListEmptyComponent={
          <Text tone="muted" className="px-4">
            <ShownText value={term('screens.post.noComments')} />
          </Text>
        }
        ListFooterComponent={footer}
        contentContainerStyle={{ paddingBottom: 16 }}
        refreshControl={
          <RefreshControl refreshing={d.refreshing} onRefresh={() => void d.refresh()} />
        }
      />
      <View
        className="gap-2 rounded-t-sheet bg-card px-3 pb-3 pt-2.5 dark:bg-card-dark"
        style={softShadow}
      >
        <ActingAsChips actingAs={actingAs} />
        {actingAs.error ? (
          <View className="flex-row items-center gap-2">
            <Text tone="destructive" accessibilityRole="alert" className="flex-1">
              {errorText(actingAs.error)}
            </Text>
            <Button variant="ghost" label={term('app.error.retry')} onPress={actingAs.retry} />
          </View>
        ) : null}
        <View className="flex-row items-end gap-2">
          <View className="flex-1">
            <Input
              testID="comment-input"
              label={term('screens.post.addComment')}
              value={draft}
              onChangeText={setDraft}
              multiline
              // A long comment scrolls in its box, so Send stays above the keyboard.
              className="max-h-36"
            />
          </View>
          <Button
            testID="comment-send"
            label={term('screens.post.send')}
            disabled={!canSend}
            onPress={() => void send()}
          />
        </View>
      </View>
    </>
  );

  return (
    <>
      {story && shows === 'page' ? (
        <ArticleReader
          story={story}
          publisher={publisher}
          onBack={onBack}
          onToggleLike={likePost}
          onMore={onMore}
          onShare={onShare}
          notice={notice}
          talkOpen={talkOpen}
          onTalkOpenChange={setTalkOpen}
          talk={talk}
        />
      ) : (
        <KeyboardAvoidingView
          className="flex-1"
          // Padding on both: Android draws edge to edge (SDK 58), so the window no
          // longer shrinks for the keyboard. The view sits inside the safe area, so
          // the keyboard's overlap already leaves out the bottom inset.
          behavior="padding"
        >
          {talk}
        </KeyboardAvoidingView>
      )}
      <ItemMenu
        target={menu}
        mine={menuMine}
        onClose={() => setMenu(null)}
        onEdit={
          subject === 'event'
            ? undefined
            : () => {
                setMenu(null);
                setEditing(true);
              }
        }
        onDelete={() => {
          setConfirm(menu);
          setMenu(null);
        }}
        onReport={() => {
          setReport(menu);
          setMenu(null);
        }}
        onHide={
          organizer
            ? () => {
                setHiding(menu);
                setMenu(null);
              }
            : undefined
        }
      />
      <DeleteConfirm
        target={confirm}
        busy={deleting}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void confirmDelete()}
      />
      <ReportSheet
        open={report !== null}
        onOpenChange={(open) => (open ? undefined : setReport(null))}
        client={client}
        subjectType={report?.type ?? 'post'}
        subjectId={report?.type === 'comment' ? report.id : post.id}
      />
      <HideSheet
        open={hiding !== null}
        onOpenChange={(open) => (open ? undefined : setHiding(null))}
        client={client}
        subjectType={hiding?.type ?? 'post'}
        subjectId={hiding?.type === 'comment' ? hiding.id : post.id}
        onHidden={hidden}
      />
      {editing ? (
        <EditPostSheet
          open
          // As stored, not in the version shown: Save would write its language.
          post={d.state.post}
          onClose={() => setEditing(false)}
          onSave={d.editPost}
        />
      ) : null}
    </>
  );
}

export function PostDetail({ client, ...props }: Props) {
  const [shows, setShows] = useState<Shows>(null);
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      {shows === 'page' ? null : <Header onBack={props.onBack} subject={shows} />}
      {client ? (
        <Detail client={client} onShows={setShows} {...props} />
      ) : (
        <Text tone="muted" className="px-4">
          {errorText('unavailable')}
        </Text>
      )}
    </SafeAreaView>
  );
}
