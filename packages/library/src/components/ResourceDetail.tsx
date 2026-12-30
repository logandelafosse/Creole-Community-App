// A resource's screen (K79): its picture, type, title and description, and
// Open resource, which opens the link outside the app. A YouTube video or
// playlist and a Spotify podcast also play here, in the player the app passes in,
// once the member presses the picture. Nothing of the player loads before that.
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Badge, Button, Card, ErrorState, ScreenTop, Text } from '@kv/ui/native';
import { useState, type ComponentType } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';

import {
  isPodcast,
  playableMedia,
  useResource,
  type PlayableMedia,
  type Resource,
  type SpotifyMedia,
  type YouTubeMedia,
} from '../index';
import { languageLabel, ResourceImage, typeLabel, useOpenLink } from './ResourceParts';

export type PlayerFailure =
  | 'offline'
  /** YouTube doesn't let it play here, or it is gone. */
  | 'refused'
  /** Something else went wrong. */
  | 'broken'
  /** The phone closed the player to free memory. */
  | 'stopped';

export type PlayerProps<Media extends PlayableMedia = PlayableMedia> = {
  /** Read once: to play another, give the component a new key. */
  media: Media;
  /** A link pressed in the player. */
  onOutsideLink: (url: string) => void;
  onFailed: (why: PlayerFailure) => void;
};
export type VideoPlayerProps = PlayerProps<YouTubeMedia>;
export type PodcastPlayerProps = PlayerProps<SpotifyMedia>;

export type ResourceDetailProps = {
  client: Client | null;
  resourceId: string;
  /** What plays videos and podcasts in the app. */
  player: ComponentType<PlayerProps>;
  onBack: () => void;
};

type PlayableProps = {
  resource: Resource;
  media: PlayableMedia;
  player: ResourceDetailProps['player'];
  onOutsideLink: (url: string) => void;
};

/** The picture with a play button, then the player in its place. */
function Playable({ resource, media, player: Player, onOutsideLink }: PlayableProps) {
  const [state, setState] = useState<'ready' | 'playing' | PlayerFailure>('ready');
  const newest =
    media.kind === 'show' ? (
      <Text tone="muted">
        <ShownText value={term('screens.library.newestEpisode')} />
      </Text>
    ) : null;
  if (state === 'playing') {
    // YouTube asks for at least 200 points each way. Spotify's player with the cover is 352 high.
    const size = isPodcast(media)
      ? 'h-[352px]'
      : 'bg-muted dark:bg-muted-dark aspect-video min-h-[200px]';
    return (
      <>
        <View className={`w-full ${size}`}>
          <Player media={media} onOutsideLink={onOutsideLink} onFailed={setState} />
        </View>
        {newest}
      </>
    );
  }
  return (
    <>
      <ResourceImage
        resource={resource}
        wide
        podcast={isPodcast(media)}
        onPlay={state === 'refused' ? undefined : () => setState('playing')}
      />
      {state === 'ready' || state === 'stopped' ? (
        newest
      ) : (
        <Text tone="destructive" accessibilityRole="alert">
          {state === 'offline' ? (
            errorText('network')
          ) : (
            <ShownText
              value={term(
                isPodcast(media)
                  ? 'screens.library.cannotPlayPodcast'
                  : 'screens.library.cannotPlay',
              )}
            />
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
  if (error) {
    return (
      <ErrorState title={errorText(error)} retryLabel={term('app.error.retry')} onRetry={retry} />
    );
  }
  if (!resource) {
    return <ActivityIndicator className="py-10" accessibilityLabel={t('app.loading')} />;
  }
  const media = playableMedia(resource.url);
  const openLabel = !media ? 'open' : isPodcast(media) ? 'openOnSpotify' : 'openOnYouTube';
  return (
    <Card testID="resource-detail" className="mx-3">
      {media ? (
        <Playable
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
        label={term(`screens.library.${openLabel}`)}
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
