// Spotify's player inside the app (docs/integrations.md, "Spotify"). The web view is a
// stand-in; the page it holds is run on its own, against a stand-in for Spotify's script.
import type { PodcastPlayerProps } from '@kv/library/native';
import { act, configure, render, screen } from '@testing-library/react-native';
import vm from 'node:vm';
import { AppState } from 'react-native';

import { HIDE, LOAD_MS, SHOW } from '@/library/playerPage';
import { MediaPlayer } from '@/library/MediaPlayer';
import { podcastPage } from '@/library/podcastPage';
import { PodcastPlayer } from '@/library/PodcastPlayer';
import { PodcastPlayer as WebPlayer } from '@/library/PodcastPlayer.web';

configure({ defaultIncludeHiddenElements: true });

type WebViewProps = Record<string, unknown> & {
  source: { html: string };
  onMessage: (e: { nativeEvent: { data: string } }) => void;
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
jest.mock('expo-application', () => ({ applicationId: 'app.nouzot.community' }));

const SHOW_LINK = { kind: 'show', id: '7AE8J1XDKV7k1Gq8uXV3Sn' } as const;
const props = (): PodcastPlayerProps => ({
  media: SHOW_LINK,
  onOutsideLink: jest.fn(),
  onFailed: jest.fn(),
});

let appState: ((now: 'active' | 'background') => void) | undefined;
beforeEach(() => {
  mockPage = null;
  mockInject.mockReset();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
    appState = listener as typeof appState;
    return { remove: jest.fn() };
  });
});

describe('the podcast player on a phone', () => {
  test("holds Spotify's own player, and lets Android play protected sound", async () => {
    await render(<PodcastPlayer {...props()} />);
    expect(mockPage?.source.html).toContain('src="https://open.spotify.com/embed/iframe-api/v1"');
    expect(mockPage).toMatchObject({ allowsProtectedMedia: true, thirdPartyCookiesEnabled: false });
    // The web view's own ground is white, also in dark mode.
    expect(mockPage?.style).toEqual({ backgroundColor: 'transparent' });
  });

  test('goes on in the background, and pauses when another screen is over it', async () => {
    await render(<PodcastPlayer {...props()} />);
    mockInject.mockClear();
    appState?.('background');
    appState?.('active');
    expect(mockInject).not.toHaveBeenCalled();
    mockLeaveScreen?.();
    expect(mockInject).toHaveBeenLastCalledWith(HIDE);
  });

  test('says that it did not load', async () => {
    const given = props();
    await render(<PodcastPlayer {...given} />);
    await act(async () => mockPage?.onMessage({ nativeEvent: { data: 'offline' } }));
    expect(given.onFailed).toHaveBeenCalledWith('offline');
  });

  test('a podcast gets the podcast player, and a video the video player', async () => {
    const { media: _, ...rest } = props();
    const { rerender } = await render(<MediaPlayer {...rest} media={SHOW_LINK} />);
    expect(screen.getByTestId('podcast-player')).toBeTruthy();
    await rerender(<MediaPlayer {...rest} media={{ kind: 'video', id: 'abcdefghijk' }} />);
    expect(screen.getByTestId('video-player')).toBeTruthy();
  });
});

/** Runs the page's own script the way Spotify's script would call it. */
function run() {
  const [, after = ''] = podcastPage(SHOW_LINK).split('<script>');
  const [script = ''] = after.split('</script>');
  const words: string[] = [];
  const on: Record<string, (e?: object) => void> = {};
  const controller = {
    play: jest.fn(),
    pause: jest.fn(),
    addListener: (name: string, listener: (e?: object) => void) => void (on[name] = listener),
  };
  let options: object | undefined;
  const context: Record<string, unknown> = {
    document: { getElementById: () => ({}) },
    setTimeout,
    clearTimeout,
    ReactNativeWebView: { postMessage: (word: string) => words.push(word) },
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(script, context);
  const js = (code: string) => vm.runInContext(code, context);
  return {
    words,
    js,
    ...controller,
    arrive: () => {
      context.api = {
        createController: (_: object, given: object, made: (c: typeof controller) => void) => {
          options = given;
          made(controller);
        },
      };
      js('onSpotifyIframeApiReady(api)');
      return options;
    },
    ready: () => on.ready?.(),
    plays: () => on.playback_update?.({ data: { isPaused: false } }),
  };
}

describe('the page that holds the podcast player', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('shows the player, and plays the show once it is ready, only once', () => {
    const page = run();
    expect(page.arrive()).toMatchObject({ uri: 'spotify:show:7AE8J1XDKV7k1Gq8uXV3Sn' });
    expect(page.words).toEqual(['shown']);
    expect(page.play).not.toHaveBeenCalled();
    page.ready();
    page.ready();
    expect(page.play).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(LOAD_MS);
    expect(page.words).toEqual(['shown']);
  });

  test("says that it didn't load when the player takes too long", () => {
    const page = run();
    page.arrive();
    jest.advanceTimersByTime(LOAD_MS);
    expect(page.words).toEqual(['shown', 'offline']);
  });

  test("says that it didn't load when Spotify's script can't be reached", () => {
    expect(podcastPage(SHOW_LINK)).toContain(
      `src="https://open.spotify.com/embed/iframe-api/v1" onerror="say('offline')"`,
    );
    const page = run();
    page.js("say('offline')");
    expect(page.words).toEqual(['offline']);
  });

  test('left right after it was told to play, it stops as soon as it starts', () => {
    const page = run();
    page.arrive();
    page.ready();
    page.js(HIDE);
    expect(page.pause).toHaveBeenCalledTimes(1);
    page.plays();
    expect(page.pause).toHaveBeenCalledTimes(2);
  });

  test('left before it was ready, it does not start; back, the member can play it', () => {
    const page = run();
    page.js(HIDE);
    page.arrive();
    page.ready();
    expect(page.play).not.toHaveBeenCalled();
    page.plays();
    expect(page.pause).toHaveBeenCalledTimes(1);
    page.js(SHOW);
    page.plays();
    expect(page.pause).toHaveBeenCalledTimes(1);
  });
});

test("on the web it is Spotify's own player in a frame that may play whole episodes", () => {
  const frame = WebPlayer(props()).props as { src: string; allow: string };
  expect(frame.src).toBe('https://open.spotify.com/embed/show/7AE8J1XDKV7k1Gq8uXV3Sn');
  expect(frame.allow).toContain('encrypted-media');
});
