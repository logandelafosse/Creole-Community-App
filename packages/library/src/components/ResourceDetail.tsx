// A resource's screen (K79): its picture, type, title and description, and
// Open resource, which opens the link outside the app. A YouTube video or
// playlist also plays here, in the player the app passes in, once the member
// presses its picture. Nothing of the player loads before that.
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Badge, Button, Card, ErrorState, ScreenTop, Text } from '@kv/ui/native';
import { useState, type ComponentType } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';

import { useResource, youtubeMedia, type Resource, type YouTubeMedia } from '../index';
import { languageLabel, ResourceImage, typeLabel, useOpenLink } from './ResourceParts';

export type VideoPlayerProps = {
  /** Read once: to play another, give the component a new key. */
  media: YouTubeMedia;
  /** A link pressed in the player. */
  onOutsideLink: (url: string) => void;
  /** `refused`: YouTube doesn't let it play here, or it is gone. */
  onFailed: (why: 'offline' | 'refused') => void;
};

export type ResourceDetailProps = {
  client: Client | null;
  resourceId: string;
  /** What plays YouTube videos in the app. */
  player: ComponentType<VideoPlayerProps>;
  onBack: () => void;
};

type VideoProps = {
  resource: Resource;
  media: YouTubeMedia;
  player: ResourceDetailProps['player'];
  onOutsideLink: (url: string) => void;
};

/** The picture with a play button, then the player in its place. */
function Video({ resource, media, player: Player, onOutsideLink }: VideoProps) {
  const [state, setState] = useState<'ready' | 'playing' | 'offline' | 'refused'>('ready');
  if (state === 'playing') {
    // YouTube asks for at least 200 points each way.
    return (
      <View className="bg-muted dark:bg-muted-dark aspect-video min-h-[200px] w-full">
        <Player media={media} onOutsideLink={onOutsideLink} onFailed={setState} />
      </View>
    );
  }
  return (
    <>
      <ResourceImage
        resource={resource}
        wide
        onPlay={state === 'refused' ? undefined : () => setState('playing')}
      />
      {state === 'ready' ? null : (
        <Text tone="destructive" accessibilityRole="alert">
          {state === 'offline' ? (
            errorText('network')
          ) : (
            <ShownText value={term('screens.library.cannotPlay')} />
          )}
        </Text>
      )}
    </>
  );
}

function Detail({
  client,
  resourceId,
  player,
}: Omit<ResourceDetailProps, 'client' | 'onBack'> & { client: Client }) {
  const { resource, error, retry } = useResource(client, resourceId);
  const link = useOpenLink();
  const [dbg, setDbg] = useState('D');
  (globalThis as any).kvDbg = (w: string) => setDbg((d) => (d + ' | ' + w.replace('dbg:', '')).slice(0, 1500));
  if (error) {
    return (
      <ErrorState title={errorText(error)} retryLabel={term('app.error.retry')} onRetry={retry} />
    );
  }
  if (!resource) {
    return <ActivityIndicator className="py-10" accessibilityLabel={t('app.loading')} />;
  }
  const media = youtubeMedia(resource.url);
  return (
    <Card testID="resource-detail" className="mx-3">
      <Text testID="kv-dbg" variant="caption">{dbg}</Text>
      {media ? (
        <Video
          resource={resource}
          media={media}
          player={player}
          onOutsideLink={(url) => void link.open(url)}
        />
      ) : (
        <ResourceImage resource={resource} wide />
      )}
      {resource.type || resource.languages.length > 0 ? (
        <View className="flex-row flex-wrap gap-2">
          {resource.type ? <Badge label={typeLabel(resource.type)} /> : null}
          {resource.languages.map((code) => (
            <Badge key={code} label={languageLabel(code)} />
          ))}
        </View>
      ) : null}
      <Text variant="heading" accessibilityRole="header">
        {resource.title}
      </Text>
      {resource.description ? <Text>{resource.description}</Text> : null}
      <Button
        label={term(media ? 'screens.library.openOnYouTube' : 'screens.library.open')}
        accessibilityHint={media ? undefined : t('screens.library.openHint')}
        variant={media ? 'secondary' : 'primary'}
        onPress={() => void link.open(resource.url)}
        className="self-start"
      />
      {link.error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(link.error)}
        </Text>
      ) : null}
    </Card>
  );
}

export function ResourceDetail({ client, resourceId, player, onBack }: ResourceDetailProps) {
  return (
    <ScrollView contentContainerClassName="gap-3 pb-6 pt-2">
      <ScreenTop
        title={term('screens.library.title')}
        onBack={onBack}
        backLabel={term('screens.library.back')}
      />
      {client ? (
        <Detail client={client} resourceId={resourceId} player={player} />
      ) : (
        <ErrorState
          title={errorText('unavailable')}
          retryLabel={term('screens.library.back')}
          onRetry={onBack}
        />
      )}
    </ScrollView>
  );
}
