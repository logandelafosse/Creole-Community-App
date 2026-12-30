// What plays inside the app, whichever service it comes from.
import { spotifyMedia, type SpotifyMedia } from './spotify';
import { youtubeMedia, type YouTubeMedia } from './youtube';

export type PlayableMedia = YouTubeMedia | SpotifyMedia;

export const isPodcast = (media: PlayableMedia): media is SpotifyMedia =>
  media.kind === 'show' || media.kind === 'episode';

/** What a link plays in the app; null when it only opens outside. */
export const playableMedia = (url: string): PlayableMedia | null =>
  youtubeMedia(url) ?? spotifyMedia(url);
