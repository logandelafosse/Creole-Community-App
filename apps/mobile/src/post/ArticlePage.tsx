// The publisher's live page, inside the app: with YouTube's player in the
// library (VideoPlayer.tsx), the only place that shows a web page. Logan's
// decision of 2026-12-28: members read without leaving the app, and the
// publisher gets the page view. So the page is theirs: it loads once, only when
// a member opened it, and we add no script or style of our own and take nothing
// from it. (The package adds one listener of its own on iOS, which
// tells onNavigationStateChange of address changes. The page may see that it
// was opened from an app.)
// What it may use of the phone: no files and no place. On iOS its asks for the
// camera and microphone are refused. On Android the package has no such switch
// and passes them on to the phone, which refuses them unasked because our builds
// block both permissions (app.config.ts); in Expo Go, which has them, the phone
// asks the member. A file that the page offers for download is saved on Android,
// in Downloads; Android 9 and older ask for storage first.
// It keeps the site's cookies, as a browser would (no `incognito`, which on
// Android would also clear every other page's). The web build has
// ArticlePage.web.tsx.
import { webLink } from '@kv/kernel';
import { t } from '@kv/localization';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { ActivityIndicator, AppState, BackHandler, Platform, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { pageLink } from './pageLink';

export type ArticlePageProps = {
  /** An https address. Read once: to load another page, give the component a new key. */
  url: string;
  /** A link to another site, for the phone's browser. */
  onOutsideLink: (url: string) => void;
  onFailed: (why: 'offline' | 'failed') => void;
};

// How iOS (NSURLErrorNotConnectedToInternet) and Android say that there is no connection.
const isOffline = (e: { code: number; description: string }) =>
  e.code === -1009 || e.description.includes('ERR_INTERNET_DISCONNECTED');

// How long another site may take to give way to the publisher's page, once we go back.
const BACK_MS = 5000;

function Page({ url, onOutsideLink, onFailed }: ArticlePageProps) {
  // A new object would make the web view load the page again.
  const [source] = useState({ uri: url });
  const [loading, setLoading] = useState(true);
  const view = useRef<WebView<object>>(null);
  const canGoBack = useRef(false);
  // The publisher's page shows. Until then nothing was tapped on it.
  const landed = useRef(false);
  // What the page has done since the member last did something. However often it leaves or
  // redirects, one act of theirs opens the browser once and goes back once.
  const done = useRef({ opened: false, wentBack: false });
  const memberActed = () => {
    done.current = { opened: false, wentBack: false };
  };
  // The other site we are going back from, until the publisher's page shows.
  const left = useRef<string | null>(null);
  const backTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(backTimer.current), []);

  const openOutside = (to: string) => {
    if (done.current.opened) return;
    done.current.opened = true;
    onOutsideLink(to);
  };

  // The rule's second half. Android shows a page unasked when the rule's answer takes over
  // 250 ms, and never asks about a form that is sent (POST), so check where the page is too.
  const checkPlace = ({ url: at, canGoBack: back }: { url: string; canGoBack: boolean }) => {
    const where = pageLink(at, source.uri);
    if (where === 'inside') {
      left.current = null;
      clearTimeout(backTimer.current);
      // Android starts a page once it shows; iOS before its redirects, so there it has to load.
      if (Platform.OS === 'android') landed.current = true;
      return;
    }
    if (!landed.current) return onFailed('failed');
    const site = webLink(at)?.site ?? at;
    // Android names a page more than once.
    if (site === left.current) return;
    view.current?.stopLoading();
    if (where === 'outside') openOutside(at);
    if (!back || done.current.wentBack) return onFailed('failed');
    done.current.wentBack = true;
    left.current = site;
    clearTimeout(backTimer.current);
    backTimer.current = setTimeout(() => onFailed('failed'), BACK_MS);
    view.current?.goBack();
  };

  // Once a page shows, only the publisher's own error takes its place. False for another's.
  const failedAt = (at: string, why: 'offline' | 'failed') => {
    const ours = !landed.current || pageLink(at, source.uri) === 'inside';
    if (ours) onFailed(why);
    return ours;
  };

  // Android's Back button: back in the page first, then out of the screen. Only while this
  // screen is in front, not under a member's page opened from the comments.
  useFocusEffect(
    useCallback(() => {
      const back = BackHandler.addEventListener('hardwareBackPress', () => {
        if (!canGoBack.current) return false;
        memberActed();
        view.current?.goBack();
        return true;
      });
      // Back from the browser. A screen reader's press is no touch, so this counts for it.
      const resumed = AppState.addEventListener('change', (now) => {
        if (now === 'active') memberActed();
      });
      return () => {
        back.remove();
        resumed.remove();
      };
    }, []),
  );

  return (
    <View className="flex-1" onTouchStart={memberActed}>
      {/* `object`: the package's own default for its extra props allows none at all. */}
      <WebView<object>
        ref={view}
        source={source}
        // Every address asks the rule below. With a shorter list the library itself hands
        // the others to the phone, whatever their scheme.
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={({ url: to, isTopFrame, navigationType, title }) => {
          // A player set in the page (iOS asks about those too): part of it, not a link.
          if (isTopFrame === false) return /^(https|about):/i.test(to);
          const where = pageLink(to, source.uri);
          if (where === 'inside') return true;
          // On iOS a title, a tap or a sent form means that a page shows already.
          if (Platform.OS === 'ios' && (title || /^(click|formsubmit)$/.test(navigationType)))
            landed.current = true;
          // The first page went elsewhere, untapped: nothing to show, and no browser either.
          if (!landed.current) onFailed('failed');
          else if (where === 'outside') openOutside(to);
          return false;
        }}
        onLoadStart={(e) => checkPlace(e.nativeEvent)}
        onNavigationStateChange={(state) => {
          canGoBack.current = state.canGoBack;
        }}
        onLoadEnd={() => {
          landed.current = true;
          setLoading(false);
        }}
        onError={(event) => {
          const e = event.nativeEvent;
          // Else the package draws its own error panel over the page.
          if (!failedAt(e.url, isOffline(e) ? 'offline' : 'failed')) event.preventDefault();
        }}
        onHttpError={({ nativeEvent: e }) => void failedAt(e.url, 'failed')}
        // The phone ended the page's process, for memory: it would stay blank.
        onRenderProcessGone={() => onFailed('failed')}
        onContentProcessDidTerminate={() => onFailed('failed')}
        // iOS has no Back button: a swipe goes back in the page.
        allowsBackForwardNavigationGestures
        // A long press would load the linked page to preview it.
        allowsLinkPreview={false}
        setSupportMultipleWindows={false}
        javaScriptCanOpenWindowsAutomatically={false}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        geolocationEnabled={false}
        mediaCapturePermissionGrantType="deny"
        thirdPartyCookiesEnabled={false}
        mixedContentMode="never"
      />
      {loading ? (
        <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
          <ActivityIndicator accessibilityLabel={t('app.loading')} />
        </View>
      ) : null}
    </View>
  );
}

/** Null where the app can't show the page: the web build. */
export const ArticlePage: ComponentType<ArticlePageProps> | null = Page;
