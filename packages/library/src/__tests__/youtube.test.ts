import { readFileSync } from 'node:fs';
import path from 'node:path';

import { youtubeMedia } from '../index';

const ID = 'abc_EFG-ijk';
const LIST = 'PLabcdefghijklmnop_-';

describe('youtubeMedia', () => {
  test.each([
    `https://www.youtube.com/watch?v=${ID}`,
    `https://m.youtube.com/watch?app=desktop&v=${ID}&t=30s#top`,
    `https://youtube.com/watch?v=${ID}&list=${LIST}`,
    `https://music.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}?si=x`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}?feature=share`,
    `HTTPS://WWW.YouTube.com/embed/${ID}`,
  ])('%s is a video', (url) => {
    expect(youtubeMedia(url)).toEqual({ kind: 'video', id: ID });
  });

  test('a playlist link is a playlist', () => {
    expect(youtubeMedia(`https://www.youtube.com/playlist?list=${LIST}`)).toEqual({
      kind: 'playlist',
      id: LIST,
    });
  });

  test.each([
    'https://www.youtube.com/@someone',
    'https://www.youtube.com/channel/UCabcdefghijk',
    'https://www.youtube.com/',
    'https://www.youtube.com/watch',
    'https://www.youtube.com/watch?v=short',
    // Nothing that could end a string or a tag in the player's page.
    `https://www.youtube.com/watch?v=${'"</script>x'}`,
    'https://www.youtube.com/playlist?list=PL"abcdefghijkl',
    `https://example.com/watch?v=${ID}`,
    `https://notyoutube.com/watch?v=${ID}`,
    `https://youtube.com.example.com/watch?v=${ID}`,
    `https://example.com/?u=https://www.youtube.com/watch?v=${ID}`,
  ])('%s stays a link', (url) => {
    expect(youtubeMedia(url)).toBeNull();
  });

  // The day-one library: 145 videos, 7 playlists and 10 channels.
  test("knows every YouTube link of Nouzòt's library", () => {
    const file = path.join(__dirname, '../../../../data/library/nouzot.json');
    const { resources } = JSON.parse(readFileSync(file, 'utf8')) as {
      resources: { url: string }[];
    };
    const urls = resources.map((r) => r.url).filter((url) => url.includes('youtu'));
    const missed = urls.filter((url) => !youtubeMedia(url));
    expect(missed.filter((url) => !url.startsWith('https://www.youtube.com/@'))).toEqual([]);
    expect(urls.length).toBeGreaterThan(missed.length);
  });
});
