// The web build's player: YouTube's own, in a frame. The browser gives it the
// site's address itself, and YouTube says in it when a video can't play here.
// This file also keeps the web view's package out of the web bundle.
import type { VideoPlayerProps } from '@kv/library/native';
import { t } from '@kv/localization';

export function VideoPlayer({ media: { kind, id } }: VideoPlayerProps) {
  const what = kind === 'video' ? `${id}?` : `videoseries?list=${id}&`;
  return (
    <iframe
      data-testid="video-player"
      title={t('screens.library.formats.video')}
      src={`https://www.youtube.com/embed/${what}autoplay=1&playsinline=1&rel=0`}
      referrerPolicy="strict-origin-when-cross-origin"
      allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
      allowFullScreen
      style={{ border: 0, width: '100%', height: '100%' }}
    />
  );
}
