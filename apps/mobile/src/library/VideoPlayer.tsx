// YouTube's own player inside the app (Logan, 2026-12-29), for a library
// resource that is a video or a playlist there. It loads only once a member
// pressed play. YouTube allows no play in the background, so it pauses when the
// app or the screen goes out of sight. The web build has VideoPlayer.web.tsx.
import type { VideoPlayerProps } from '@kv/library/native';

import { PlayerFrame } from './PlayerFrame';
import { playerPage } from './playerPage';

export function VideoPlayer({ media, ...props }: VideoPlayerProps) {
  return (
    <PlayerFrame {...props} testID="video-player" page={(origin) => playerPage(media, origin)} />
  );
}
