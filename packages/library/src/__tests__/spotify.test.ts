import { isPodcast, playableMedia, spotifyMedia } from '../index';

const ID = '7AE8J1XDKV7k1Gq8uXV3Sn';

describe('spotifyMedia', () => {
  test.each([
    `https://open.spotify.com/show/${ID}`,
    `https://open.spotify.com/show/${ID}?si=x&utm_source=copy-link`,
    `https://open.spotify.com/intl-fr/show/${ID}#top`,
    `HTTPS://Open.Spotify.com/show/${ID}/`,
  ])('%s is a podcast', (url) => {
    expect(spotifyMedia(url)).toEqual({ kind: 'show', id: ID });
  });

  test('an episode link is one episode', () => {
    expect(spotifyMedia(`https://open.spotify.com/episode/${ID}`)).toEqual({
      kind: 'episode',
      id: ID,
    });
  });

  test.each([
    `https://open.spotify.com/playlist/${ID}`,
    `https://open.spotify.com/artist/${ID}`,
    `https://open.spotify.com/track/${ID}`,
    'https://open.spotify.com/show/short',
    `https://open.spotify.com/show/${ID}x`,
    // Nothing that could end a string or a tag in the player's page.
    `https://open.spotify.com/show/${'"</script>'.padEnd(22, 'x')}`,
    `https://open.spotify.com.example.com/show/${ID}`,
    `https://example.com/?u=https://open.spotify.com/show/${ID}`,
  ])('%s stays a link', (url) => {
    expect(spotifyMedia(url)).toBeNull();
  });
});

test('playableMedia knows a video from a podcast', () => {
  const video = playableMedia('https://youtu.be/abcdefghijk');
  const podcast = playableMedia(`https://open.spotify.com/show/${ID}`);
  expect([video && isPodcast(video), podcast && isPodcast(podcast)]).toEqual([false, true]);
  expect(playableMedia('https://example.com/')).toBeNull();
});
