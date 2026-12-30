import { err, ok, type Client, type Result } from '@kv/kernel';
import { openExternal } from '@kv/kernel/native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { useEffect } from 'react';
import { View } from 'react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { ResourceDetail, type PlayerProps } from '../../native';

jest.mock('@kv/kernel/native', () => ({ openExternal: jest.fn() }));
const openLink = openExternal as jest.MockedFunction<typeof openExternal>;

const ROW = {
  resource_id: 'r1',
  type_code: 'learning',
  title: 'A title',
  description: 'A description.',
  url: 'https://example.com/r/1',
  image_url: null,
  post_id: null,
  languages: ['louisiana_french', 'a_new_one'],
};

const VIDEO = {
  ...ROW,
  type_code: 'video',
  url: 'https://www.youtube.com/watch?v=abcdefghijk',
  image_url: 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg',
};

/** The app's player, stood in for: what it was last given. */
let played: PlayerProps | null = null;
const Player = (props: PlayerProps) => {
  useEffect(() => {
    played = props;
  });
  return <View testID="player" />;
};

const show = (result: Result<unknown> = ok([ROW]), onBack = jest.fn()) => {
  const rpc = jest.fn(async () => result);
  const client = { rpc } as unknown as Client;
  return {
    rpc,
    view: render(
      <ResourceDetail client={client} resourceId="r1" player={Player} onBack={onBack} />,
    ),
  };
};

afterEach(() => {
  openLink.mockReset();
  played = null;
});

describe('ResourceDetail', () => {
  test('shows the resource with its type and description', async () => {
    const { rpc, view } = show();
    await waitFor(() => expect(screen.getByText('A title')).toBeTruthy());
    expect(rpc).toHaveBeenCalledWith('get_resource', { resource: 'r1' });
    expect(screen.getByText('Learning')).toBeTruthy();
    expect(screen.getByText('Louisiana French')).toBeTruthy();
    expect(screen.getByText('A description.')).toBeTruthy();
    expect(screen.getByRole('image', { name: 'Website' })).toBeTruthy();
    const json = (await view).toJSON();
    expect(unlabeledControls(json)).toEqual([]);
    expect(smallTouchTargets(json)).toEqual([]);
  });

  test('its picture says what the resource is', async () => {
    show(ok([{ ...ROW, type_code: 'video', image_url: 'https://example.com/i.jpg' }]));
    await waitFor(() => expect(screen.getByRole('image', { name: 'Video' })).toBeTruthy());
    expect(screen.getByTestId('resource-image-r1')).toBeTruthy();
  });

  test("Open resource opens its link in the phone's browser", async () => {
    openLink.mockResolvedValue(ok(undefined));
    show();
    await waitFor(() => expect(screen.getByText('Open resource')).toBeTruthy());
    await fireEvent.press(screen.getByText('Open resource'));
    expect(openLink).toHaveBeenCalledWith('https://example.com/r/1');
  });

  test('says so when the link cannot be opened', async () => {
    openLink.mockResolvedValue(err('open_failed'));
    show();
    await waitFor(() => expect(screen.getByText('Open resource')).toBeTruthy());
    await fireEvent.press(screen.getByText('Open resource'));
    await waitFor(() => expect(screen.getByText('The link could not be opened.')).toBeTruthy());
  });

  test('a resource that is gone says so; Back leaves', async () => {
    const onBack = jest.fn();
    show(ok([]), onBack);
    await waitFor(() =>
      expect(screen.getByText("We couldn't find that. It may have been removed.")).toBeTruthy(),
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalled();
  });
});

describe('a YouTube video', () => {
  const play = () => fireEvent.press(screen.getByRole('button', { name: 'Play video' }));
  const fails = (why: Parameters<PlayerProps['onFailed']>[0]) =>
    act(async () => played?.onFailed(why));

  test('loads no player until the member presses its picture, then plays there', async () => {
    const { view } = show(ok([VIDEO]));
    await waitFor(() => expect(screen.getByText('A title')).toBeTruthy());
    expect(screen.getByTestId('resource-image-r1')).toBeTruthy();
    expect(played).toBeNull();
    const json = (await view).toJSON();
    expect(unlabeledControls(json)).toEqual([]);
    expect(smallTouchTargets(json)).toEqual([]);
    await play();
    expect(played?.media).toEqual({ kind: 'video', id: 'abcdefghijk' });
    // Nothing of ours lies over YouTube's player: the picture is gone.
    expect(screen.queryByTestId('resource-image-r1')).toBeNull();
    expect(screen.getByText('A title')).toBeTruthy();
  });

  test('a playlist without a picture plays too', async () => {
    const list = 'PLabcdefghijklmnop';
    show(ok([{ ...VIDEO, image_url: null, url: `https://www.youtube.com/playlist?list=${list}` }]));
    await waitFor(() => expect(screen.getByText('A title')).toBeTruthy());
    await play();
    expect(played?.media).toEqual({ kind: 'playlist', id: list });
  });

  test('Open on YouTube opens its link, before and while it plays', async () => {
    openLink.mockResolvedValue(ok(undefined));
    show(ok([VIDEO]));
    await waitFor(() => expect(screen.getByText('Open on YouTube')).toBeTruthy());
    expect(screen.queryByText('Open resource')).toBeNull();
    await fireEvent.press(screen.getByText('Open on YouTube'));
    await play();
    await fireEvent.press(screen.getByText('Open on YouTube'));
    expect(openLink.mock.calls).toEqual([[VIDEO.url], [VIDEO.url]]);
  });

  test("a link pressed in the player opens in the phone's browser", async () => {
    openLink.mockResolvedValue(ok(undefined));
    show(ok([VIDEO]));
    await waitFor(() => expect(screen.getByText('A title')).toBeTruthy());
    await play();
    await act(async () => played?.onOutsideLink('https://www.youtube.com/@someone'));
    expect(openLink).toHaveBeenCalledWith('https://www.youtube.com/@someone');
  });

  test('one that YouTube keeps to itself says so, and has no play button', async () => {
    show(ok([VIDEO]));
    await waitFor(() => expect(screen.getByText('A title')).toBeTruthy());
    await play();
    await fails('refused');
    expect(
      screen.getByText("This video can't play in the app. You can watch it on YouTube."),
    ).toBeTruthy();
    expect(screen.queryByTestId('player')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Play video' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open on YouTube' })).toBeTruthy();
  });

  test('with no connection it says so, and play tries again', async () => {
    show(ok([VIDEO]));
    await waitFor(() => expect(screen.getByText('A title')).toBeTruthy());
    await play();
    await fails('offline');
    expect(screen.queryByTestId('player')).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
    await play();
    expect(screen.getByTestId('player')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('after another error it says so too, and can be tried again', async () => {
    show(ok([VIDEO]));
    await waitFor(() => expect(screen.getByText('A title')).toBeTruthy());
    await play();
    await fails('broken');
    expect(screen.getByText(/can't play in the app/)).toBeTruthy();
    await play();
    expect(screen.getByTestId('player')).toBeTruthy();
  });

  test('when the phone closed the player, its picture is back and nothing is blamed', async () => {
    show(ok([VIDEO]));
    await waitFor(() => expect(screen.getByText('A title')).toBeTruthy());
    await play();
    await fails('stopped');
    expect(screen.queryByTestId('player')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    await play();
    expect(screen.getByTestId('player')).toBeTruthy();
  });

  test('a channel is a page, so it stays a link', async () => {
    show(ok([{ ...VIDEO, url: 'https://www.youtube.com/@someone' }]));
    await waitFor(() => expect(screen.getByText('Open resource')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Play video' })).toBeNull();
  });
});

describe('a Spotify podcast', () => {
  const PODCAST = { ...ROW, url: 'https://open.spotify.com/show/7AE8J1XDKV7k1Gq8uXV3Sn' };
  const play = () => fireEvent.press(screen.getByRole('button', { name: 'Play podcast' }));

  test('loads no player until the member presses play, and says which episode it has', async () => {
    const { view } = show(ok([PODCAST]));
    await waitFor(() => expect(screen.getByText('A title')).toBeTruthy());
    expect(played).toBeNull();
    expect(
      screen.getByText('The newest episode plays here. The others are on Spotify.'),
    ).toBeTruthy();
    const json = (await view).toJSON();
    expect(unlabeledControls(json)).toEqual([]);
    expect(smallTouchTargets(json)).toEqual([]);
    await play();
    expect(played?.media).toEqual({ kind: 'show', id: '7AE8J1XDKV7k1Gq8uXV3Sn' });
    expect(screen.queryByRole('button', { name: 'Play podcast' })).toBeNull();
    expect(screen.getByText(/newest episode plays here/)).toBeTruthy();
  });

  test('Open on Spotify opens its link', async () => {
    openLink.mockResolvedValue(ok(undefined));
    show(ok([PODCAST]));
    await waitFor(() => expect(screen.getByText('Open on Spotify')).toBeTruthy());
    await fireEvent.press(screen.getByText('Open on Spotify'));
    expect(openLink).toHaveBeenCalledWith(PODCAST.url);
  });

  test('one that fails says so in words for a podcast', async () => {
    show(ok([PODCAST]));
    await waitFor(() => expect(screen.getByText('A title')).toBeTruthy());
    await play();
    await act(async () => played?.onFailed('broken'));
    expect(
      screen.getByText("This podcast can't play in the app. You can listen on Spotify."),
    ).toBeTruthy();
    expect(screen.queryByText(/newest episode plays here/)).toBeNull();
    await play();
    expect(screen.getByTestId('player')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('music stays a link', async () => {
    show(ok([{ ...PODCAST, url: 'https://open.spotify.com/playlist/7AE8J1XDKV7k1Gq8uXV3Sn' }]));
    await waitFor(() => expect(screen.getByText('Open resource')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Play podcast' })).toBeNull();
  });
});

describe('library module', () => {
  test('opens links only through openExternal, never an in-app browser', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.name === '__tests__'
          ? []
          : e.isDirectory()
            ? files(path.join(dir, e.name))
            : [path.join(dir, e.name)],
      );
    const src = files(path.join(__dirname, '..', '..'));
    expect(src.length).toBeGreaterThan(3);
    for (const f of src) {
      expect(readFileSync(f, 'utf8')).not.toMatch(
        /expo-web-browser|WebBrowser|react-native-webview|Linking/,
      );
    }
  });
});
