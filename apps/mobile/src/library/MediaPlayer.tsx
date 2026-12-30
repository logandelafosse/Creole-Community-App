// The player for a library resource: Spotify's for a podcast, else YouTube's.
import { isPodcast } from '@kv/library';
import type { PlayerProps } from '@kv/library/native';

import { PodcastPlayer } from './PodcastPlayer';
import { VideoPlayer } from './VideoPlayer';

export function MediaPlayer({ media, ...props }: PlayerProps) {
  return isPodcast(media) ? (
    <PodcastPlayer media={media} {...props} />
  ) : (
    <VideoPlayer media={media} {...props} />
  );
}
