// The web build's podcast player: Spotify's own, in a frame. The member presses play
// there once more, since the frame's address can't ask it to start. This file also keeps
// the web view's package out of the web bundle.
import type { PodcastPlayerProps } from '@kv/library/native';
import { t } from '@kv/localization';

export function PodcastPlayer({ media: { kind, id } }: PodcastPlayerProps) {
  return (
    <iframe
      data-testid="podcast-player"
      title={t('screens.library.formats.audio')}
      src={`https://open.spotify.com/embed/${kind}/${id}`}
      // Without encrypted-media, Spotify plays a short preview only.
      allow="autoplay; encrypted-media; clipboard-write; fullscreen; picture-in-picture"
      style={{ border: 0, width: '100%', height: '100%' }}
    />
  );
}
