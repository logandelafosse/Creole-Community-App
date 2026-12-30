// Spotify's own player inside the app (Logan, 2026-12-30), for a library
// resource that is a podcast there. It loads only once a member pressed play. It
// pauses when another screen is over it, and goes on when the member locks the
// phone or opens another app, as long as the phone lets it. The web build has PodcastPlayer.web.tsx.
import type { PodcastPlayerProps } from '@kv/library/native';

import { PlayerFrame } from './PlayerFrame';
import { podcastPage } from './podcastPage';

export function PodcastPlayer({ media, ...props }: PodcastPlayerProps) {
  return (
    <PlayerFrame
      {...props}
      testID="podcast-player"
      page={() => podcastPage(media)}
      playsInBackground
      protectedMedia
    />
  );
}
