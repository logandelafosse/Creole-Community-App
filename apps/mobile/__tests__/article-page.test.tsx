// An article read inside the app: the publisher's live page in a web view,
// under our bars (docs/design/README.md, "An article's page"). The web view is
// a stand-in that keeps each page load and the props it was given.
import { err, ok, type Client } from '@kv/kernel';
import { openExternal } from '@kv/kernel/native';
import { setUiLanguage } from '@kv/localization';
import { PortalHost } from '@kv/ui/native';
import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppState, BackHandler, Platform } from 'react-native';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

import { openFromCard } from '@/post/cardTap';
import { PostDetail } from '@/post/PostDetail';

configure({ defaultIncludeHiddenElements: true });

type PageProps = Record<string, unknown> & {
  source: { uri: string };
  onShouldStartLoadWithRequest: (r: {
    url: string;
    isTopFrame?: boolean;
    navigationType?: string;
    title?: string;
  }) => boolean;
  onLoadStart: (e: { nativeEvent: { url: string; canGoBack: boolean } }) => void;
  onNavigationStateChange: (s: { canGoBack: boolean }) => void;
  onLoadEnd: () => void;
  onError: (e: {
    nativeEvent: { url: string; code: number; description: string };
    preventDefault: () => void;
  }) => void;
  onHttpError: (e: { nativeEvent: { url: string; statusCode: number } }) => void;
  onRenderProcessGone: () => void;
};
/** What the web view was asked to load, one entry per view mounted or address changed. */
const mockLoads: string[] = [];
const mockGoBack = jest.fn();
const mockStop = jest.fn();
let mockPage: PageProps | null = null;

jest.mock('react-native-webview', () => {
  const { useEffect, useImperativeHandle } = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    WebView: ({ ref, ...props }: PageProps & { ref: never }) => {
      const { source } = props;
      useImperativeHandle(ref, () => ({ goBack: mockGoBack, stopLoading: mockStop }));
      // The real one loads again for a new source object with another address.
      useEffect(() => void mockLoads.push(source.uri), [source]);
      useEffect(() => {
        mockPage = props;
      });
      return <View testID="web-view" />;
    },
  };
});
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: (effect: () => void) =>
    jest.requireActual<typeof import('react')>('react').useEffect(effect, [effect]),
}));
jest.mock('@kv/kernel/native', () => ({
  ...jest.requireActual('@kv/kernel/native'),
  openExternal: jest.fn(),
}));
const outside = openExternal as jest.MockedFunction<typeof openExternal>;

const version = (lang: string) => ({
  headline: `Headline ${lang}`,
  teaser: `Teaser ${lang}`,
  url: `https://www.paper.example/${lang}/1`,
  published_at: '2026-12-10T12:00:00Z',
});
const BOTH = { ...version('lou'), versions: { lou: version('lou'), en: version('en') } };

const row = (preview: object) => ({
  post_id: 'p1',
  author_actor_id: 'page1',
  author_kind: 'page',
  author_name: 'Parish Paper',
  author_avatar_media_id: null,
  text: null,
  photo_media_ids: [],
  link_url: null,
  group_id: null,
  content_language: 'lou',
  state: 'published',
  subject_type: 'article',
  subject_id: 's1',
  subject_preview: preview,
  created_at: '2026-12-10T11:00:00Z',
  edited_at: null,
  mine: false,
  comment_count: 1,
  reaction_counts: { like: 4 },
  my_reaction: null,
  unavailable: null,
  shareable: true,
});
const comment = {
  comment_id: 'c1',
  author_actor_id: 'a2',
  author_kind: 'member',
  author_name: 'Jules Guidry',
  author_avatar_media_id: null,
  text: 'A sample comment',
  state: 'published',
  created_at: '2026-12-10T11:30:00Z',
  mine: false,
  reaction_counts: {},
  my_reaction: null,
};

function fake(first: object = BOTH) {
  let preview = first;
  const calls: [string, unknown][] = [];
  /** Calls that find no connection. */
  const failing = new Set<string>();
  const answers: Record<string, () => unknown> = {
    get_post: () => [row(preview)],
    list_comments: () => [comment],
    list_article_sections: () => [],
    react: () => null,
    add_comment: () => [{ comment_id: 'c2', state: 'published' }],
  };
  const rpc = async (name: string, args: unknown) => {
    calls.push([name, args]);
    if (failing.has(name)) return err('network');
    return answers[name] ? ok(answers[name]()) : err('not_found');
  };
  const me = { actor_id: 'me', kind: 'member', name: 'Ada Broussard', avatar_media_id: null };
  const view = async (name: string) => ok(name === 'my_actors' ? [me] : []);
  const sent = (name: string) => calls.filter(([n]) => n === name).map(([, args]) => args);
  /** What the server says of the article from now on. */
  const serve = (next: object) => void (preview = next);
  return { client: { rpc, view } as unknown as Client, sent, failing, serve };
}

async function open({ preview = BOTH as object, read = true } = {}) {
  const { client, sent, failing, serve } = fake(preview);
  const nav = { onBack: jest.fn(), onOpenAuthor: jest.fn(), onDeleted: jest.fn() };
  if (read) openFromCard('p1');
  const view = await render(
    <>
      <PostDetail client={client} postId="p1" {...nav} />
      <PortalHost />
    </>,
  );
  await screen.findByText(read && !('withdrawn' in preview) ? 'Parish Paper' : /^Headline/);
  return { sent, nav, view, failing, serve };
}

/** The page shows this address: as Android tells it, when it replaces the page before. */
const land = (url: string, canGoBack = false) =>
  act(async () => page().onLoadStart({ nativeEvent: { url, canGoBack } }));
/** Opened, and its page has loaded. */
async function opened() {
  const all = await open();
  await land(page().source.uri);
  await act(async () => page().onLoadEnd());
  return all;
}
/** Asks the rule about an address, and answers what it said. */
async function ask(url: string, more: object = {}) {
  let answer: boolean | null = null;
  await act(async () => {
    answer = page().onShouldStartLoadWithRequest({ url, ...more });
  });
  return answer;
}
const FAILED = "Parish Paper's page could not be loaded.";

const page = () => {
  if (!mockPage) throw new Error('no page');
  return mockPage;
};
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
/** Answers whether the package was told not to draw its own error panel. */
async function fail(code: number, description = '', url = '') {
  const preventDefault = jest.fn();
  await act(async () =>
    page().onError({ nativeEvent: { url, code, description }, preventDefault }),
  );
  return preventDefault.mock.calls.length > 0;
}
/** A finger on the page: whatever the page does next may be the member's doing. */
const touch = () => fireEvent(screen.getByTestId('web-view'), 'touchStart');
const HOME = 'https://www.paper.example/en/1';

beforeEach(() => {
  mockLoads.length = 0;
  mockPage = null;
  mockGoBack.mockReset();
  mockStop.mockReset();
  outside.mockReset().mockResolvedValue(ok(undefined));
});
afterEach(() => act(() => setUiLanguage('en')));

describe('the page', () => {
  test('loads once for a card tap, and never again while the reader likes, comments or reads the comments', async () => {
    const { sent } = await open();
    expect(mockLoads).toEqual(['https://www.paper.example/en/1']);
    await act(async () => page().onLoadEnd());
    await fireEvent.press(screen.getByRole('togglebutton', { name: 'Like 4' }));
    await screen.findByText('Liked 5');
    await press('Comments 1');
    await fireEvent.changeText(screen.getByTestId('comment-input'), 'My comment');
    await fireEvent.press(screen.getByTestId('comment-send'));
    await screen.findByText('My comment');
    expect(mockLoads).toHaveLength(1);
    // The same calls as on any post.
    expect(sent('react')).toEqual([{ target_type: 'post', target_id: 'p1', kind: 'like' }]);
    expect(sent('add_comment')).toEqual([
      expect.objectContaining({ post: 'p1', text: 'My comment', acting_as: 'me' }),
    ]);
  });

  test('waits for a tap when the post was opened another way, such as a notification', async () => {
    await open({ read: false });
    expect(await screen.findByText('A sample comment')).toBeTruthy();
    expect(screen.queryByTestId('web-view')).toBeNull();
    expect(mockLoads).toEqual([]);
    await press('Read article');
    expect(mockLoads).toEqual(['https://www.paper.example/en/1']);
  });

  test('gets no script or style of ours, is not read, and gets no files, place or, on iOS, camera', async () => {
    await open();
    const given = Object.keys(page());
    expect(given.filter((p) => /inject|onMessage|userAgent|applicationName/i.test(p))).toEqual([]);
    expect(page()).toMatchObject({
      source: { uri: 'https://www.paper.example/en/1' },
      allowFileAccess: false,
      allowFileAccessFromFileURLs: false,
      allowUniversalAccessFromFileURLs: false,
      setSupportMultipleWindows: false,
      javaScriptCanOpenWindowsAutomatically: false,
      geolocationEnabled: false,
      thirdPartyCookiesEnabled: false,
      mediaCapturePermissionGrantType: 'deny',
      allowsLinkPreview: false,
      mixedContentMode: 'never',
      // Every address comes to our rule; the library would hand others to the phone.
      originWhitelist: ['*'],
    });
    expect(page().incognito).toBeUndefined();
  });

  test.each([
    ['https://www.paper.example/en/2', true, false],
    ['https://paper.example/en/2', true, false],
    ['http://www.paper.example/en/2', false, true],
    ['https://paper.example.evil.example/', false, true],
    ['https://shop.paper.example/', false, true],
    ['https://www.paper.example:8443/', false, true],
    ['https://www.paper.example@evil.example/', false, true],
    ['https://evil.example\\@www.paper.example/', false, true],
    ['tel:+15555550100', false, false],
    ['intent://x#Intent;end', false, false],
    ['file:///etc/hosts', false, false],
    ['javascript:alert(1)', false, false],
    ['about:blank', false, false],
    ['data:text/html,<p>x</p>', false, false],
    ['blob:https://www.paper.example/1', false, false],
  ])('a link to %s: inside %s, outside %s', async (url, inside, out) => {
    await opened();
    expect(await ask(url)).toBe(inside);
    expect(outside.mock.calls).toEqual(out ? [[url]] : []);
  });

  test('a player set in the page loads there, and opens nothing', async () => {
    await open();
    const frame = (url: string) => page().onShouldStartLoadWithRequest({ url, isTopFrame: false });
    expect(frame('https://player.example/1')).toBe(true);
    expect(frame('about:blank')).toBe(true);
    expect(frame('tel:+15555550100')).toBe(false);
    expect(frame('data:text/html,x')).toBe(false);
    expect(outside).not.toHaveBeenCalled();
  });

  test('says so when an outside link cannot be opened', async () => {
    outside.mockResolvedValue(err('open_failed'));
    await opened();
    await ask('https://other.example/');
    expect(screen.getByText('The link could not be opened.')).toBeTruthy();
  });

  test('the phone Back button goes back in the page first, then leaves', async () => {
    const listen = jest.spyOn(BackHandler, 'addEventListener');
    await open();
    const [, pressed] = listen.mock.calls.find(([name]) => name === 'hardwareBackPress')!;
    const back = pressed as () => boolean;
    expect(back()).toBe(false);
    await act(() => page().onNavigationStateChange({ canGoBack: true }));
    expect(back()).toBe(true);
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    await act(() => page().onNavigationStateChange({ canGoBack: false }));
    expect(back()).toBe(false);
    listen.mockRestore();
  });
});

// Android shows a page without the rule's answer when the answer is late, and never asks about
// a form that is sent.
describe('a page that shows an address the rule was not asked about, or refused too late', () => {
  test('stops, goes back to the publisher and opens the browser once', async () => {
    await opened();
    await land('https://other.example/', true);
    expect(mockStop).toHaveBeenCalledTimes(1);
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(outside.mock.calls).toEqual([['https://other.example/']]);
    await land('https://www.paper.example/en/1');
    expect(screen.getByTestId('web-view')).toBeTruthy();
    expect(mockLoads).toHaveLength(1);
  });

  test('does not open the browser again for a link the rule already sent there', async () => {
    await opened();
    expect(await ask('https://other.example/')).toBe(false);
    // The late answer: the page goes on, by way of a redirect.
    expect(await ask('https://other.example/home')).toBe(false);
    await land('https://other.example/', true);
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(outside.mock.calls).toEqual([['https://other.example/']]);
  });

  test('opens the browser once for a tap, however late the redirect; a later tap opens it again', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await opened();
    await touch();
    await ask('https://other.example/');
    now.mockReturnValue(1_060_000);
    await ask('https://other.example/home');
    await land('https://third.example/', true);
    now.mockRestore();
    expect(outside).toHaveBeenCalledTimes(1);
    await land(HOME);
    await touch();
    await ask('https://other.example/');
    expect(outside).toHaveBeenCalledTimes(2);
  });

  test('a link pressed with a screen reader, with no touch, opens after coming back to the app', async () => {
    const listen = AppState.addEventListener as jest.Mock;
    listen.mockClear();
    await opened();
    await ask('https://other.example/');
    for (const [, change] of listen.mock.calls) await act(async () => change('active'));
    await ask('https://other.example/');
    expect(outside).toHaveBeenCalledTimes(2);
  });

  test('a page that keeps leaving goes back once, then is a failure; a touch allows one more', async () => {
    await opened();
    await land('https://other.example/', true);
    await land(HOME);
    await touch();
    await land('https://other.example/', true);
    await land(HOME);
    expect(mockGoBack).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('web-view')).toBeTruthy();
    await land('https://other.example/', true);
    expect(mockGoBack).toHaveBeenCalledTimes(2);
    expect(outside).toHaveBeenCalledTimes(2);
    expect(screen.getByText(FAILED)).toBeTruthy();
  });

  test('the other site naming its address again, on the way back, is the same departure', async () => {
    await opened();
    await land('https://other.example/', true);
    await land('https://other.example/', true);
    await land('https://other.example/#top', true);
    await land(HOME);
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(outside).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('web-view')).toBeTruthy();
  });

  test('going back that never reaches the publisher is a failure, not a page left in the app', async () => {
    await opened();
    jest.useFakeTimers();
    await land('https://other.example/2', true);
    await land('https://other.example/1', true);
    expect(screen.getByTestId('web-view')).toBeTruthy();
    await act(async () => jest.advanceTimersByTime(5000));
    jest.useRealTimers();
    expect(screen.getByText(FAILED)).toBeTruthy();
  });

  test('a site left before another no longer counts against the page once it is back', async () => {
    await opened();
    jest.useFakeTimers();
    await land('https://other.example/', true);
    await touch();
    await land('https://third.example/', true);
    await land(HOME);
    await act(async () => jest.advanceTimersByTime(5000));
    jest.useRealTimers();
    expect(screen.getByTestId('web-view')).toBeTruthy();
  });

  test("another site's error leaves the article; the publisher's own does not", async () => {
    await opened();
    await ask('https://other.example/');
    // Else the package draws its own error panel over the article.
    expect(await fail(-6, 'net::ERR_CONNECTION_REFUSED', 'https://other.example/')).toBe(true);
    await act(async () =>
      page().onHttpError({ nativeEvent: { url: 'https://other.example/', statusCode: 500 } }),
    );
    expect(screen.getByTestId('web-view')).toBeTruthy();
    await fail(-6, 'net::ERR_CONNECTION_REFUSED', 'https://www.paper.example/en/2');
    expect(screen.getByText(FAILED)).toBeTruthy();
  });

  test('with nothing to go back to, or another site after going back, it is a failure', async () => {
    await opened();
    await land('https://other.example/');
    expect(mockGoBack).not.toHaveBeenCalled();
    expect(screen.queryByTestId('web-view')).toBeNull();
    expect(screen.getByText(FAILED)).toBeTruthy();
    await press('Try again');
    await land('https://www.paper.example/en/1');
    await act(async () => page().onLoadEnd());
    await land('https://a.example/', true);
    await land('https://b.example/', true);
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(screen.getByText(FAILED)).toBeTruthy();
  });

  test.each(['data:text/html,x', 'about:blank'])('%s goes back, with no browser', async (url) => {
    await opened();
    await land(url, true);
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(outside).not.toHaveBeenCalled();
  });
});

describe('a first load that leaves the publisher', () => {
  test.each(['https://other.example/', 'http://www.paper.example/en/1', 'intent://x#Intent;end'])(
    'a redirect to %s shows the failed card, and opens nothing untapped',
    async (url) => {
      await open();
      expect(await ask(url)).toBe(false);
      expect(screen.getByText(FAILED)).toBeTruthy();
      expect(screen.queryByLabelText('Loading')).toBeNull();
      expect(outside).not.toHaveBeenCalled();
    },
  );

  test('so does one that lands outside', async () => {
    await open();
    await land('https://other.example/', true);
    expect(screen.getByText(FAILED)).toBeTruthy();
    expect(outside).not.toHaveBeenCalled();
    expect(mockGoBack).not.toHaveBeenCalled();
  });

  test('iOS says a page starts before its redirects, so one that started may still fail', async () => {
    await open();
    await land('https://www.paper.example/en/1');
    await ask('https://other.example/', { isTopFrame: true, navigationType: 'other' });
    expect(screen.getByText(FAILED)).toBeTruthy();
    expect(outside).not.toHaveBeenCalled();
  });

  test.each([
    { navigationType: 'other', title: 'A headline' },
    { navigationType: 'formsubmit', title: '' },
  ])('on iOS a page that shows stays, before it has all loaded: %j', async (how) => {
    await open();
    await land(HOME);
    await ask('https://other.example/', { isTopFrame: true, ...how });
    expect(outside).toHaveBeenCalledWith('https://other.example/');
    await ask('tel:+15555550100', { isTopFrame: true, ...how });
    expect(screen.getByTestId('web-view')).toBeTruthy();
  });

  test('a tap before the page has all loaded opens the browser, and the page stays', async () => {
    await open();
    await land('https://www.paper.example/en/1');
    await ask('https://other.example/', { isTopFrame: true, navigationType: 'click' });
    expect(outside).toHaveBeenCalledWith('https://other.example/');
    // Android doesn't say what was tapped, but starts only once the page shows.
    await screen.unmount();
    outside.mockClear();
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    await open();
    await land('https://www.paper.example/en/1');
    await ask('https://other.example/');
    os.restore();
    expect(outside).toHaveBeenCalledWith('https://other.example/');
    expect(screen.getByTestId('web-view')).toBeTruthy();
  });
});

describe('our bars', () => {
  test('the header has Back, the publisher and the languages; another language loads its page once', async () => {
    const { nav, view } = await open();
    expect(screen.getByRole('header', { name: 'Parish Paper' })).toBeTruthy();
    expect(screen.queryByRole('header', { name: 'Article' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'English' })).toBeChecked();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    await fireEvent.press(screen.getByRole('radio', { name: 'Kouri-Vini' }));
    expect(mockLoads).toEqual([
      'https://www.paper.example/en/1',
      'https://www.paper.example/lou/1',
    ]);
    await press('Back');
    expect(nav.onBack).toHaveBeenCalledTimes(1);
  });

  test("starts in the app's language, and a story in one language has no switch", async () => {
    await act(() => setUiLanguage('lou'));
    await open();
    expect(mockLoads).toEqual(['https://www.paper.example/lou/1']);
    await screen.unmount();
    await open({ preview: { ...version('en'), versions: { en: version('en') } } });
    expect(screen.queryByRole('radio')).toBeNull();
  });

  test('the comments open over the page and say once where they stay', async () => {
    const { nav } = await open();
    expect(screen.queryByText('A sample comment')).toBeNull();
    await press('Comments 1');
    expect(screen.getByText('A sample comment')).toBeTruthy();
    expect(screen.getByText('Talk about it in Nouzòt')).toBeTruthy();
    expect(
      screen.getAllByText(
        "Likes and comments stay in Nouzòt. They do not appear on Parish Paper's site.",
      ),
    ).toHaveLength(1);
    expect(screen.getByTestId('web-view')).toBeTruthy();
    // A member's page opens under no sheet.
    await fireEvent.press(screen.getByTestId('comment-item-author'));
    expect(nav.onOpenAuthor).toHaveBeenCalledWith('a2');
    expect(screen.queryByText('A sample comment')).toBeNull();
  });

  test('a pull to refresh that fails in the comments says so, and leaves the page and them', async () => {
    const { failing } = await opened();
    await press('Comments 1');
    const pull = () =>
      act(async () => screen.getByTestId('post-comments').props.refreshControl.props.onRefresh());
    failing.add('get_post');
    await pull();
    expect(screen.getByText(/You seem to be offline/)).toBeTruthy();
    expect(screen.getByText('A sample comment')).toBeTruthy();
    expect(screen.getByTestId('web-view')).toBeTruthy();
    failing.clear();
    await pull();
    expect(screen.queryByText(/You seem to be offline/)).toBeNull();
    expect(mockLoads).toHaveLength(1);
  });

  test('a refresh that no longer has the language being read keeps its page; a tap loads another', async () => {
    const { serve } = await opened();
    await press('Comments 1');
    serve({ ...version('lou'), versions: { lou: version('lou'), fr: version('fr') } });
    await act(async () =>
      screen.getByTestId('post-comments').props.refreshControl.props.onRefresh(),
    );
    expect(screen.queryByRole('radio', { name: 'English' })).toBeNull();
    expect(mockLoads).toEqual([HOME]);
    await press('Close');
    await press('Open in browser');
    expect(outside).toHaveBeenCalledWith(HOME);
    await fireEvent.press(screen.getByRole('radio', { name: 'Kouri-Vini' }));
    expect(mockLoads).toEqual([HOME, 'https://www.paper.example/lou/1']);
  });

  test('opens the page in the browser, and keeps the report menu', async () => {
    await open();
    await press('Open in browser');
    expect(outside).toHaveBeenCalledWith('https://www.paper.example/en/1');
    await press('More options');
    expect(screen.getByTestId('post-menu-report')).toBeTruthy();
  });
});

describe('when the page does not load', () => {
  test('shows the headline and teaser; Try again loads it once more', async () => {
    await open();
    await fail(-6, 'net::ERR_CONNECTION_REFUSED');
    expect(screen.queryByTestId('web-view')).toBeNull();
    expect(screen.getByText('Headline en')).toBeTruthy();
    expect(screen.getByText('Teaser en')).toBeTruthy();
    expect(screen.getByText(FAILED)).toBeTruthy();
    await press('Try again');
    expect(screen.getByTestId('web-view')).toBeTruthy();
    expect(mockLoads).toHaveLength(2);
  });

  test.each([
    [-1009, 'The Internet connection appears to be offline.'],
    [-2, 'net::ERR_INTERNET_DISCONNECTED'],
  ])('says the phone is offline (%s)', async (code, description) => {
    await open();
    await fail(code, description);
    expect(screen.getByText(/You seem to be offline/)).toBeTruthy();
    // The bars stay, so the comments can still be read.
    await press('Comments 1');
    expect(screen.getByText('A sample comment')).toBeTruthy();
  });

  test('an error answer from the site, and a page the phone closed, are failures too', async () => {
    await open();
    await act(async () => page().onHttpError({ nativeEvent: { url: '', statusCode: 404 } }));
    expect(screen.getByText(FAILED)).toBeTruthy();
    await press('Try again');
    await act(async () => page().onRenderProcessGone());
    expect(screen.getByText(FAILED)).toBeTruthy();
  });
});

describe('the story without its page', () => {
  test('a withdrawn story says so, loads nothing and keeps its comments', async () => {
    await open({ preview: { ...BOTH, withdrawn: true } });
    expect(screen.getByText("This article is no longer on Parish Paper's site.")).toBeTruthy();
    expect(screen.queryByText('Read article')).toBeNull();
    expect(screen.getByText('A sample comment')).toBeTruthy();
    await waitFor(() => expect(mockLoads).toEqual([]));
  });

  test('an address that is not https stays out of the app', async () => {
    const old = { ...version('en'), url: 'http://paper.example/1' };
    await open({ preview: { ...old, versions: { en: old } }, read: false });
    await press('Read article');
    expect(outside).toHaveBeenCalledWith('http://paper.example/1');
    expect(mockLoads).toEqual([]);
  });

  test('the shown version is the one for the headline, the language and the comments', async () => {
    await open({ read: false });
    expect(screen.getByText('Headline en')).toBeTruthy();
    expect(screen.queryByText('Headline lou')).toBeNull();
    const spoken = () => screen.getByTestId('feed-item').props.accessibilityLabel as string;
    expect(spoken()).toContain('English');
    expect(spoken()).toContain('Headline en');
    await fireEvent.press(screen.getByRole('radio', { name: 'Kouri-Vini' }));
    expect(screen.getByText('Headline lou')).toBeTruthy();
    expect(screen.getByText('Headline lou').props.accessibilityLanguage).toBe('lou');
    expect(spoken()).toContain('Kouri-Vini');
    expect(spoken()).toContain('Headline lou');
  });
});
