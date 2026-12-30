// What the app can play of Spotify: a podcast, or one episode of one. Music
// plays in full only for people signed in to Spotify, so it stays a link.

/** What a Spotify link plays. The id holds letters and digits only. */
export type SpotifyMedia = { kind: 'show' | 'episode'; id: string };

const PODCAST =
  /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(show|episode)\/([a-z0-9]{22})\/?(?:[?#]|$)/i;

/** What a link plays on Spotify; null for another site, music, or a link we don't know. */
export function spotifyMedia(url: string): SpotifyMedia | null {
  const [, kind, id] = PODCAST.exec(url) ?? [];
  if (!kind || !id) return null;
  return { kind: kind.toLowerCase() === 'show' ? 'show' : 'episode', id };
}
