// An article being read (phones): the publisher's page between our bars. Above
// it Back, the publisher and the languages; below it Like, Comments and Open
// in browser; the comments open in a sheet over the page, which stays loaded.
import Ionicons from '@expo/vector-icons/Ionicons';
import type { AuthoredPost } from '@kv/content';
import { errorText, shownLabel, term, type Shown } from '@kv/localization';
import { ArticleLanguages, useOpenLink } from '@kv/sources/native';
import { color, softShadow } from '@kv/ui';
import {
  Button,
  ErrorState,
  ScreenTop,
  Sheet,
  spokenIn,
  Text,
  toggleA11y,
  useColorScheme,
} from '@kv/ui/native';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import { ArticlePage } from './ArticlePage';
import type { Story } from './shownPost';

type Props = {
  story: Story<AuthoredPost>;
  publisher: string;
  onBack: () => void;
  onToggleLike: () => void;
  onMore?: () => void;
  onShare?: () => void;
  /** What the last like or share said, already in words. */
  notice: ReactNode;
  talkOpen: boolean;
  onTalkOpenChange: (open: boolean) => void;
  /** The comments and their box. */
  talk: ReactNode;
};

type IconProps = {
  icon: ComponentProps<typeof Ionicons>['name'];
  label: Shown;
  onPress: () => void;
};

function IconButton({ icon, label, onPress }: IconProps) {
  const scheme = useColorScheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={shownLabel(label)}
      onPress={onPress}
      className="min-h-touch min-w-touch items-center justify-center rounded-full active:bg-muted dark:active:bg-muted-dark"
    >
      <Ionicons name={icon} size={24} color={color('foreground', scheme)} />
    </Pressable>
  );
}

type FrameProps = {
  story: Props['story'];
  publisher: string;
  onOutsideLink: (url: string) => void;
};

// One version's page, or what shows in its place when it did not load.
function Frame({ story: { shown }, publisher, onOutsideLink }: FrameProps) {
  const [tries, setTries] = useState(0);
  const [failed, setFailed] = useState<'offline' | 'failed' | null>(null);
  if (!failed && ArticlePage) {
    return (
      <ArticlePage key={tries} url={shown.url} onOutsideLink={onOutsideLink} onFailed={setFailed} />
    );
  }
  const spoken = spokenIn(shown.language);
  return (
    <ScrollView className="flex-1" contentContainerClassName="gap-3 px-4 py-4">
      <Text variant="heading" accessibilityRole="header" {...spoken}>
        {shown.headline}
      </Text>
      {shown.teaser ? <Text {...spoken}>{shown.teaser}</Text> : null}
      <ErrorState
        title={
          failed === 'offline'
            ? errorText('network')
            : term('screens.article.failed', { publisher })
        }
        retryLabel={term('app.error.retry')}
        onRetry={() => {
          setFailed(null);
          setTries((n) => n + 1);
        }}
      />
    </ScrollView>
  );
}

export function ArticleReader(props: Props) {
  const { story, publisher, onBack, onToggleLike, onMore, onShare, notice, talk } = props;
  const { article, shown, post, setLanguage } = story;
  const link = useOpenLink();
  const liked = post.myReaction === 'like';
  const likes = { n: post.reactions.like ?? 0 };
  const like = (
    <Button
      {...toggleA11y(liked)}
      variant={liked ? 'destructive' : 'muted'}
      label={term(liked ? 'screens.article.liked' : 'screens.article.like', likes)}
      onPress={onToggleLike}
    />
  );
  const comments = term('screens.article.comments', { n: post.commentCount });

  return (
    <>
      <ScreenTop
        title={publisher}
        onBack={onBack}
        backLabel={term('screens.post.back')}
        backTestID="post-back"
        end={
          onMore ? (
            <IconButton
              icon="ellipsis-horizontal"
              label={term('content.feedItem.more')}
              onPress={onMore}
            />
          ) : undefined
        }
      />
      <View className="px-4 pb-3 pt-2">
        <ArticleLanguages article={article} shown={shown.language} onChange={setLanguage} />
      </View>
      <Frame
        key={shown.language}
        story={story}
        publisher={publisher}
        onOutsideLink={(url) => void link.open(url)}
      />
      <View className="gap-2 bg-card px-3 pb-3 pt-2.5 dark:bg-card-dark" style={softShadow}>
        {link.error ? (
          <Text tone="destructive" accessibilityRole="alert">
            {errorText(link.error)}
          </Text>
        ) : null}
        {props.talkOpen ? null : notice}
        <View className="flex-row flex-wrap items-center gap-2">
          {like}
          <Button
            className="flex-1"
            label={comments}
            onPress={() => props.onTalkOpenChange(true)}
          />
          {onShare ? (
            <IconButton
              icon="share-outline"
              label={term('content.feedItem.share')}
              onPress={onShare}
            />
          ) : null}
          <IconButton
            icon="open-outline"
            label={term('screens.article.openInBrowser')}
            onPress={() => void link.open(shown.url)}
          />
        </View>
      </View>
      <Sheet
        tall
        open={props.talkOpen}
        onOpenChange={props.onTalkOpenChange}
        title={term('screens.article.talk')}
        description={term('screens.article.talkNote', { publisher })}
      >
        <View className="flex-row flex-wrap items-center gap-2 pb-3">
          {like}
          <Button
            variant="ghost"
            className="ml-auto"
            label={term('screens.post.close')}
            onPress={() => props.onTalkOpenChange(false)}
          />
        </View>
        {notice}
        {talk}
      </Sheet>
    </>
  );
}
