// YouTube's player inside the app (docs/integrations.md, "YouTube"). The web
// view is a stand-in that keeps the props it was given; the page it holds is
// run on its own, against a stand-in for YouTube's script.
import type { VideoPlayerProps } from '@kv/library/native';
import { act, configure, render, screen } from '@testing-library/react-native';
import vm from 'node:vm';
import { AppState, BackHandler } from 'react-native';

import { LEAVE_FULLSCREEN, PAUSE, playerPage } from '@/library/playerPage';
import { VideoPlayer } from '@/library/VideoPlayer';
import { VideoPlayer as WebPlayer } from '@/library/VideoPlayer.web';

configure({ defaultIncludeHiddenElements: true });

type WebViewProps = Record<string, unknown> & {
  source: { html: string; baseUrl: string };
  onShouldStartLoadWithRequest: (r: { url: string; isTopFrame?: boolean }) => boolean;
  onLoadStart: (e: { nativeEvent: { url: string } }) => void;
  onMessage: (e: { nativeEvent: { data: string } }) => void;
  onRenderProcessGone: () => void;
};
let mockPage: WebViewProps | null = null;
const mockInject = jest.fn();
jest.mock('react-native-webview', () => {
  const { useEffect, useImperativeHandle } = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    WebView: ({ ref, ...props }: WebViewProps & { ref: never }) => {
      useImperativeHandle(ref, () => ({ injectJavaScript: mockInject }));
      useEffect(() => {
        mockPage = props;
      });
      return <View testID="web-view" />;
    },
  };
});
let mockLeaveScreen: (() => void) | undefined;
jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => () => void) =>
    jest.requireActual<typeof import('react')>('react').useEffect(() => {
      mockLeaveScreen = effect();
      return mockLeaveScreen;
    }, [effect]),
}));
jest.mock('expo-application', () => ({ applicationId: 'app.nouzot.community.Dev' }));

const page = () => {
  if (!mockPage) throw new Error('no web view');
  return mockPage;
};
const ORIGIN = 'https://app.nouzot.community.dev';
const MEDIA = { kind: 'video', id: 'abcdefghijk' } as const;
const LIST = { kind: 'playlist', id: 'PLabcdefghijklmnop' } as const;

async function open(media: VideoPlayerProps['media'] = MEDIA) {
  const onOutsideLink = jest.fn();
  const onFailed = jest.fn();
  await render(<VideoPlayer media={media} onOutsideLink={onOutsideLink} onFailed={onFailed} />);
  return { onOutsideLink, onFailed };
}
const say = (data: string) => act(async () => page().onMessage({ nativeEvent: { data } }));

let back: (() => unknown) | undefined;
let appState: ((now: 'active' | 'background' | 'inactive') => void) | undefined;
beforeEach(() => {
  mockPage = null;
  mockInject.mockReset();
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, listener) => {
    back = listener as typeof back;
    return { remove: jest.fn() };
  });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
    appState = listener as typeof appState;
    return { remove: jest.fn() };
  });
});

describe('the player on a phone', () => {
  test("its page names the app, as YouTube asks, and holds YouTube's own player", async () => {
    await open();
    const { source } = page();
    expect(source.baseUrl).toBe(ORIGIN);
    expect(source.html).toContain('<script src="https://www.youtube.com/iframe_api"');
    expect(source.html).toContain('content="strict-origin-when-cross-origin"');
    expect(source.html).toContain(`"origin":"${ORIGIN}"`);
  });

  test('shows that it loads, and nothing of ours once the player is there', async () => {
    await open();
    expect(screen.getByLabelText('Loading')).toBeTruthy();
    await say('shown');
    expect(screen.queryByLabelText('Loading')).toBeNull();
  });

  test('only its own page and the frames in it load; a link in the player goes outside', async () => {
    const { onOutsideLink } = await open();
    const ask = page().onShouldStartLoadWithRequest;
    expect(ask({ url: `${ORIGIN}/`, isTopFrame: true })).toBe(true);
    expect(ask({ url: 'about:blank', isTopFrame: true })).toBe(true);
    expect(ask({ url: 'https://www.youtube.com/embed/abcdefghijk', isTopFrame: false })).toBe(true);
    expect(ask({ url: 'intent://x', isTopFrame: false })).toBe(false);
    expect(onOutsideLink).not.toHaveBeenCalled();
    const link = 'https://www.youtube.com/watch?v=abcdefghijk';
    expect(ask({ url: link, isTopFrame: true })).toBe(false);
    expect(ask({ url: 'vnd.youtube:abcdefghijk' })).toBe(false);
    expect(ask({ url: `${ORIGIN}.example.com/` })).toBe(false);
    expect(onOutsideLink.mock.calls).toEqual([[link], [`${ORIGIN}.example.com/`]]);
  });

  test('another page that shows anyway closes the player', async () => {
    const { onFailed } = await open();
    const start = (url: string) => act(async () => page().onLoadStart({ nativeEvent: { url } }));
    await start(`${ORIGIN}/`);
    expect(onFailed).not.toHaveBeenCalled();
    await start('https://example.com/');
    expect(onFailed).toHaveBeenCalledWith('refused');
  });

  test('passes on that it did not load or may not play here', async () => {
    const { onFailed } = await open();
    await say('offline');
    await say('refused');
    await act(async () => page().onRenderProcessGone());
    expect(onFailed.mock.calls).toEqual([['offline'], ['refused'], ['refused']]);
  });

  test('Back leaves the full screen first, then the resource', async () => {
    await open();
    expect(back?.()).toBe(false);
    await say('fullscreen');
    expect(back?.()).toBe(true);
    expect(mockInject).toHaveBeenLastCalledWith(LEAVE_FULLSCREEN);
    await say('inline');
    expect(back?.()).toBe(false);
  });

  test('pauses when the app goes to the background or another screen opens over it', async () => {
    await open();
    appState?.('inactive');
    expect(mockInject).not.toHaveBeenCalled();
    appState?.('background');
    expect(mockInject.mock.calls).toEqual([[PAUSE]]);
    mockLeaveScreen?.();
    expect(mockInject.mock.calls).toEqual([[PAUSE], [PAUSE]]);
  });

  test('asks for no place, files, camera or cookies of others', async () => {
    await open();
    expect(page()).toMatchObject({
      geolocationEnabled: false,
      allowFileAccess: false,
      mediaCapturePermissionGrantType: 'deny',
      thirdPartyCookiesEnabled: false,
      setSupportMultipleWindows: false,
    });
  });
});

type Options = {
  videoId?: string;
  playerVars: Record<string, unknown>;
  events: { onError: (e: object) => void; onStateChange: (e: { data: number }) => void };
};

/** Runs the page's own script the way YouTube's script would call it. */
function run(media: VideoPlayerProps['media'], playlist: string[] | null = null) {
  const script = /<script>([^]*?)<\/script>/.exec(playerPage(media, ORIGIN))?.[1] ?? '';
  const words: string[] = [];
  const on: Record<string, () => void> = {};
  const player = {
    at: 0,
    getPlaylist: () => playlist,
    getPlaylistIndex: () => player.at,
    nextVideo: jest.fn(() => void player.at++),
    pauseVideo: jest.fn(),
  };
  let options: Options | undefined;
  const document = {
    fullscreenElement: null as object | null,
    exitFullscreen: jest.fn(),
    addEventListener: (name: string, listener: () => void) => void (on[name] = listener),
  };
  const context: Record<string, unknown> = {
    document,
    ReactNativeWebView: { postMessage: (word: string) => words.push(word) },
    YT: {
      Player: function (_: string, given: Options) {
        options = given;
        return player;
      },
    },
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(script, context);
  // Before YouTube's script arrived, a pause does nothing.
  vm.runInContext(PAUSE, context);
  expect(player.pauseVideo).not.toHaveBeenCalled();
  vm.runInContext('onYouTubeIframeAPIReady()', context);
  if (!options) throw new Error('no player made');
  return {
    words,
    on,
    player,
    options,
    document,
    js: (code: string) => vm.runInContext(code, context),
  };
}

describe('the page that holds the player', () => {
  test('plays the video at once, on the screen, with more of the same channel at the end', () => {
    const { words, options } = run(MEDIA);
    expect(words).toEqual(['shown']);
    expect(options.videoId).toBe('abcdefghijk');
    expect(options.playerVars).toEqual({ autoplay: 1, playsinline: 1, rel: 0, origin: ORIGIN });
  });

  test('says when YouTube refuses the video', () => {
    const { words, options } = run(MEDIA);
    options.events.onError({ data: 150 });
    expect(words).toEqual(['shown', 'refused']);
  });

  test('a playlist passes over what cannot play here, and says so when nothing can', () => {
    const { words, options, player } = run(LIST, ['a', 'b', 'c']);
    expect(options.videoId).toBeUndefined();
    expect(options.playerVars).toMatchObject({ listType: 'playlist', list: LIST.id });
    options.events.onError({ data: 150 });
    expect(player.at).toBe(1);
    options.events.onError({ data: 150 });
    expect(words).toEqual(['shown']);
    options.events.onError({ data: 150 });
    expect(player.at).toBe(2);
    expect(words).toEqual(['shown', 'refused']);
  });

  test('pauses, tells of the full screen, and leaves it', () => {
    const { words, on, player, document, js } = run(MEDIA);
    js(PAUSE);
    expect(player.pauseVideo).toHaveBeenCalledTimes(1);
    document.fullscreenElement = {};
    on.fullscreenchange?.();
    document.fullscreenElement = null;
    on.fullscreenchange?.();
    expect(words).toEqual(['shown', 'fullscreen', 'inline']);
    js(LEAVE_FULLSCREEN);
    expect(document.exitFullscreen).toHaveBeenCalled();
  });
});

describe('the player on the web', () => {
  const frame = (media: VideoPlayerProps['media']) =>
    WebPlayer({ media, onOutsideLink: jest.fn(), onFailed: jest.fn() }).props as {
      src: string;
      title: string;
      referrerPolicy: string;
    };

  test("is YouTube's own player in a frame that names the site", () => {
    expect(frame(MEDIA)).toMatchObject({
      src: 'https://www.youtube.com/embed/abcdefghijk?autoplay=1&playsinline=1&rel=0',
      title: 'Video',
      referrerPolicy: 'strict-origin-when-cross-origin',
    });
    expect(frame(LIST).src).toBe(
      `https://www.youtube.com/embed/videoseries?list=${LIST.id}&autoplay=1&playsinline=1&rel=0`,
    );
  });
});
