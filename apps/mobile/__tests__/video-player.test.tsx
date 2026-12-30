// YouTube's player inside the app (docs/integrations.md, "YouTube"). The web
// view is a stand-in that keeps the props it was given; the page it holds is
// run on its own, against a stand-in for YouTube's script.
import type { VideoPlayerProps } from '@kv/library/native';
import { act, configure, render, screen } from '@testing-library/react-native';
import vm from 'node:vm';
import { AppState, BackHandler } from 'react-native';

import { HIDE, LEAVE_FULLSCREEN, LOAD_MS, playerPage, SHOW } from '@/library/playerPage';
import { VideoPlayer } from '@/library/VideoPlayer';
import { VideoPlayer as WebPlayer } from '@/library/VideoPlayer.web';

configure({ defaultIncludeHiddenElements: true });

type WebViewProps = Record<string, unknown> & {
  source: { html: string; baseUrl: string };
  onShouldStartLoadWithRequest: (r: { url: string; isTopFrame?: boolean }) => boolean;
  onLoadStart: (e: { nativeEvent: { url: string } }) => void;
  onMessage: (e: { nativeEvent: { data: string } }) => void;
  onRenderProcessGone: () => void;
  onContentProcessDidTerminate: () => void;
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
    expect(onFailed).toHaveBeenCalledWith('broken');
  });

  test('passes on what went wrong, and that the phone closed the page', async () => {
    const { onFailed } = await open();
    for (const word of ['offline', 'refused', 'broken']) await say(word);
    await act(async () => page().onRenderProcessGone());
    await act(async () => page().onContentProcessDidTerminate());
    expect(onFailed.mock.calls.flat()).toEqual([
      'offline',
      'refused',
      'broken',
      'stopped',
      'stopped',
    ]);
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

  test('pauses while the app is in the background or another screen is over it', async () => {
    await open();
    mockInject.mockClear();
    appState?.('inactive');
    expect(mockInject).not.toHaveBeenCalled();
    appState?.('background');
    appState?.('active');
    expect(mockInject.mock.calls).toEqual([[HIDE], [SHOW]]);
    mockInject.mockClear();
    // Android draws the full screen over the new screen, so it has to go too.
    mockLeaveScreen?.();
    expect(mockInject.mock.calls).toEqual([[LEAVE_FULLSCREEN], [HIDE]]);
  });

  test('left before its page was there, it is told again once the player is', async () => {
    await open();
    appState?.('background');
    mockInject.mockClear();
    await say('shown');
    expect(mockInject.mock.calls).toEqual([[HIDE]]);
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
  const [, after = ''] = playerPage(media, ORIGIN).split('<script>');
  const [script = ''] = after.split('</script>');
  const words: string[] = [];
  const on: Record<string, () => void> = {};
  // Until it is ready, YouTube's player has none of its functions.
  const ready = {
    getPlaylist: () => playlist,
    getPlaylistIndex: () => at,
    nextVideo: jest.fn(() => void at++),
    pauseVideo: jest.fn(),
    getPlayerState: () => state,
  };
  let [at, state] = [0, -1];
  const player: Partial<typeof ready> = {};
  let options: Options | undefined;
  const document = {
    fullscreenElement: null as object | null,
    exitFullscreen: jest.fn(),
    addEventListener: (name: string, listener: () => void) => void (on[name] = listener),
  };
  const context: Record<string, unknown> = {
    document,
    setTimeout,
    clearTimeout,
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
  const js = (code: string) => vm.runInContext(code, context);
  const events = () => {
    if (!options) throw new Error('no player made');
    return options.events;
  };
  return {
    words,
    on,
    document,
    js,
    ...ready,
    /** YouTube's script arrived. */
    arrive: () => {
      js('onYouTubeIframeAPIReady()');
      if (!options) throw new Error('no player made');
      return options;
    },
    /** The player has its functions. */
    getReady: () => void Object.assign(player, ready),
    enters: (now: number) => {
      state = now;
      events().onStateChange({ data: now });
    },
    fails: (data: number) => events().onError({ data }),
    index: () => at,
  };
}
const [ENDED, PLAYING, PAUSED, BUFFERING] = [0, 1, 2, 3];

/** The page with YouTube's player ready in it. */
function ran(...args: Parameters<typeof run>) {
  const all = run(...args);
  const options = all.arrive();
  all.getReady();
  return { ...all, options };
}

describe('the page that holds the player', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('plays the video at once, on the screen, with more of the same channel at the end', () => {
    const { words, options } = ran(MEDIA);
    expect(words).toEqual(['shown']);
    expect(options.videoId).toBe('abcdefghijk');
    expect(options.playerVars).toEqual({ autoplay: 1, playsinline: 1, rel: 0, origin: ORIGIN });
  });

  test("says that it didn't load when YouTube's script takes too long, and only then", () => {
    const slow = run(MEDIA);
    jest.advanceTimersByTime(LOAD_MS);
    expect(slow.words).toEqual(['offline']);
    const quick = ran(MEDIA);
    jest.advanceTimersByTime(LOAD_MS);
    expect(quick.words).toEqual(['shown']);
  });

  test.each([100, 101, 150])('error %s: YouTube refuses the video', (code) => {
    const { words, fails } = ran(MEDIA);
    fails(code);
    expect(words).toEqual(['shown', 'refused']);
  });

  // 153: the app did not say who it is.
  test.each([2, 5, 153])('error %s: something else is wrong', (code) => {
    const { words, fails } = ran(LIST, ['a', 'b']);
    fails(code);
    expect(words).toEqual(['shown', 'broken']);
  });

  test('a playlist passes over what cannot play here, and says so when nothing can', () => {
    const { words, options, fails, index } = ran(LIST, ['a', 'b', 'c']);
    expect(options.videoId).toBeUndefined();
    expect(options.playerVars).toMatchObject({ listType: 'playlist', list: LIST.id });
    fails(150);
    expect(index()).toBe(1);
    fails(150);
    expect(words).toEqual(['shown']);
    fails(150);
    expect(index()).toBe(2);
    expect(words).toEqual(['shown', 'refused']);
  });

  test('a playlist that has played stays when its last video cannot play here', () => {
    const { words, fails, enters, nextVideo } = ran(LIST, ['a', 'b']);
    enters(PLAYING);
    enters(ENDED);
    nextVideo();
    fails(150);
    expect(words).toEqual(['shown']);
  });

  test('out of sight, what plays pauses, and plays again when the member presses play', () => {
    const { enters, js, pauseVideo } = ran(MEDIA);
    enters(PLAYING);
    js(HIDE);
    expect(pauseVideo).toHaveBeenCalledTimes(1);
    enters(PAUSED);
    js(SHOW);
    enters(PLAYING);
    expect(pauseVideo).toHaveBeenCalledTimes(1);
    // What is paused already needs no pause.
    enters(PAUSED);
    js(HIDE);
    enters(PLAYING);
    expect(pauseVideo).toHaveBeenCalledTimes(1);
  });

  test('left between two videos of a playlist, the next one does not start', () => {
    const list = ran(LIST, ['a', 'b']);
    list.enters(PLAYING);
    list.enters(ENDED);
    list.js(HIDE);
    list.pauseVideo.mockClear();
    list.enters(PLAYING);
    expect(list.pauseVideo).toHaveBeenCalledTimes(1);
    // One video that has ended starts again only when the member presses it.
    const one = ran(MEDIA);
    one.enters(ENDED);
    one.js(HIDE);
    one.enters(PLAYING);
    expect(one.pauseVideo).not.toHaveBeenCalled();
  });

  test.each([
    ["before YouTube's script arrived", (p: ReturnType<typeof run>) => (p.js(HIDE), p.arrive())],
    ['before the player was ready', (p: ReturnType<typeof run>) => (p.arrive(), p.js(HIDE))],
  ])('out of sight %s, the video does not start until the member is back', (_, leave) => {
    const page = run(MEDIA);
    leave(page);
    page.getReady();
    page.enters(BUFFERING);
    expect(page.pauseVideo).not.toHaveBeenCalled();
    page.enters(PLAYING);
    expect(page.pauseVideo).toHaveBeenCalledTimes(1);
    page.enters(PAUSED);
    page.js(SHOW);
    page.enters(PLAYING);
    expect(page.pauseVideo).toHaveBeenCalledTimes(1);
  });

  test('tells of the full screen, and leaves it only when it is there', () => {
    const { words, on, document, js } = ran(MEDIA);
    js(LEAVE_FULLSCREEN);
    expect(document.exitFullscreen).not.toHaveBeenCalled();
    document.fullscreenElement = {};
    on.fullscreenchange?.();
    js(LEAVE_FULLSCREEN);
    expect(document.exitFullscreen).toHaveBeenCalledTimes(1);
    document.fullscreenElement = null;
    on.fullscreenchange?.();
    expect(words).toEqual(['shown', 'fullscreen', 'inline']);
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
