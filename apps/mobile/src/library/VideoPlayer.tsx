// YouTube's own player inside the app (Logan, 2026-12-29), for a library
// resource that is a video or a playlist there. It loads only once a member
// pressed play. Beside ArticlePage, the only place that uses the web view: this
// one holds our own small page with YouTube's player in it (playerPage.ts), and
// every link in the player opens outside the app. YouTube allows no play in the
// background, so it pauses when the app or the screen goes out of sight.
// The web build has VideoPlayer.web.tsx.
import { webLink } from '@kv/kernel';
import type { VideoPlayerProps } from '@kv/library/native';
import { t } from '@kv/localization';
import * as Application from 'expo-application';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { LEAVE_FULLSCREEN, PAUSE, playerOrigin, playerPage, type PlayerWord } from './playerPage';

const VARIANTS = [
  { o: '', c: false, id: 'M7lc1UVf-VE' },
  { o: '', c: true, id: 'M7lc1UVf-VE' },
  { o: '', c: true, id: '-ocIfjydeYA' },
  { o: 'https://nouzot.app', c: true, id: 'M7lc1UVf-VE' },
  { o: '', c: false, id: '0Eq9mkAegf4' },
];
export function VideoPlayer(props: VideoPlayerProps) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((k) => Math.min(k + 1, VARIANTS.length - 1)), 14000);
    return () => clearInterval(t);
  }, []);
  const v = VARIANTS[n]!;
  return <One key={n} {...props} media={{ kind: 'video', id: v.id }} v={v} n={n} />;
}

function One({ media, onOutsideLink: out, onFailed: fail, v, n }: VideoPlayerProps & { v: (typeof VARIANTS)[0]; n: number }) {
  useEffect(() => dbg('V' + n), []);
  const dbg = (w: string) => (globalThis as any).kvDbg?.(w);
  const onFailed = (w: 'offline' | 'refused') => { dbg('FAIL ' + w); void fail; };
  const onOutsideLink = (u: string) => { dbg('OUT ' + u); out(u); };
  const [origin] = useState(() =>
    playerOrigin(Application.applicationId ?? 'app.nouzot.community'),
  );
  // A new object would make the web view load the page again.
  const [source] = useState(() => ({ html: playerPage(media, origin), baseUrl: origin }));
  const [shown, setShown] = useState(false);
  const view = useRef<WebView<object>>(null);
  const fullscreen = useRef(false);

  useFocusEffect(
    useCallback(() => {
      const web = view.current;
      // Android's Back button leaves the full screen first, then the resource.
      const back = BackHandler.addEventListener('hardwareBackPress', () => {
        if (!fullscreen.current) return false;
        view.current?.injectJavaScript(LEAVE_FULLSCREEN);
        return true;
      });
      const state = AppState.addEventListener('change', (now) => {
        if (now === 'background') view.current?.injectJavaScript(PAUSE);
      });
      return () => {
        back.remove();
        state.remove();
        web?.injectJavaScript(PAUSE);
      };
    }, []),
  );

  // Our page has no address of its own, so a phone may call it blank or data.
  const isOurs = (url: string) =>
    /^(about:blank$|data:)/i.test(url) || url.replace(/\/$/, '') === origin;

  const heard = (word: PlayerWord) => {
    dbg(word);
    if (word.startsWith('dbg')) return;
    if (word === 'shown') setShown(true);
    else if (word === 'offline' || word === 'refused') onFailed(word);
    else fullscreen.current = word === 'fullscreen';
  };

  return (
    <View testID="video-player" className="h-full w-full" onLayout={(e) => dbg('box ' + Math.round(e.nativeEvent.layout.width) + 'x' + Math.round(e.nativeEvent.layout.height))}>
      {/* `object`: the package's own default for its extra props allows none at all. */}
      <WebView<object>
        ref={view}
        source={source}
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={({ url, isTopFrame }) => {
          dbg('ask ' + isTopFrame + ' ' + url);
          // The player itself is a frame in our page (iOS asks about those too).
          if (isTopFrame === false) return /^(https|about):/i.test(url);
          if (isOurs(url)) return true;
          if (webLink(url)) onOutsideLink(url);
          return false;
        }}
        // Android shows a page unasked when the rule's answer takes over 250 ms.
        onLoadStart={({ nativeEvent: { url } }) => {
          dbg('start ' + url);
          if (!isOurs(url)) onFailed('refused');
        }}
        onMessage={({ nativeEvent }) => heard(nativeEvent.data as PlayerWord)}
        onRenderProcessGone={() => { dbg('gone'); onFailed('refused'); }}
        onError={(e) => dbg('err ' + e.nativeEvent.description)}
        onLoadEnd={() => dbg('end')}
        onContentProcessDidTerminate={() => onFailed('refused')}
        // The member's press on our play button is the one that starts it.
        mediaPlaybackRequiresUserAction={false}
        allowsInlineMediaPlayback
        allowsFullscreenVideo
        allowsLinkPreview={false}
        scrollEnabled={false}
        setSupportMultipleWindows={false}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        geolocationEnabled={false}
        thirdPartyCookiesEnabled={v.c}
        mediaCapturePermissionGrantType="deny"
        mixedContentMode="never"
      />
      {shown ? null : (
        <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
          <ActivityIndicator accessibilityLabel={t('app.loading')} />
        </View>
      )}
    </View>
  );
}
