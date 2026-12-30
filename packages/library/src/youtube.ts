// What the app can play of YouTube: one video, or a playlist. A channel is a
// page, not a video, so it stays a link.

/** What a YouTube link plays. The id holds letters, digits, `_` and `-` only. */
export type YouTubeMedia = { kind: 'video' | 'playlist'; id: string };

const VIDEO = /^[\w-]{11}$/;
const PLAYLIST = /^[\w-]{12,64}$/;

/** What a link plays on YouTube; null for another site, a channel, or a link we don't know. */
export function youtubeMedia(url: string): YouTubeMedia | null {
  const [, host = '', path = '', query = ''] =
    /^https?:\/\/([^/?#]+)\/?([^?#]*)\??([^#]*)/i.exec(url) ?? [];
  const site = host.toLowerCase().replace(/^(www|m|music)\./, '');
  const param = (name: string) =>
    query
      .split('&')
      .find((pair) => pair.startsWith(`${name}=`))
      ?.slice(name.length + 1);
  const [first = '', second] = path.split('/');
  let video: string | undefined;
  if (site === 'youtu.be') video = first;
  else if (site !== 'youtube.com') return null;
  else if (first === 'watch') video = param('v');
  else if (/^(shorts|live|embed)$/.test(first)) video = second;
  if (video && VIDEO.test(video)) return { kind: 'video', id: video };
  const list = first === 'playlist' ? param('list') : undefined;
  return list && PLAYLIST.test(list) ? { kind: 'playlist', id: list } : null;
}
