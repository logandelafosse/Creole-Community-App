// The web view that holds a player of another service inside the app: our own
// small page with the service's player in it, and nothing else. Beside
// ArticlePage, the only place that uses the web view. Every link in the player
// opens outside the app. VideoPlayer (YouTube) and PodcastPlayer (Spotify) use it.
import { webLink } from '@kv/kernel';
import type { PlayerProps } from '@kv/library/native';
import { t } from '@kv/localization';
import * as Application from 'expo-application';
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { HIDE, LEAVE_FULLSCREEN, playerOrigin, SHOW, type PlayerWord } from './playerPage';

export type PlayerFrameProps = Pick<PlayerProps, 'onOutsideLink' | 'onFailed'> & {
  testID: string;
  /** The page, for the address that names the app. Read once. */
  page: (origin: string) => string;
  /** Goes on playing while the app is in the background, as long as the phone lets it. */
  playsInBackground?: boolean;
  /** Lets Android decode protected sound: a browser that can't gets only a short preview from Spotify. */
  protectedMedia?: boolean;
};

export function PlayerFrame({
  testID,
  page,
  playsInBackground = false,
  protectedMedia = false,
  onOutsideLink,
  onFailed,
}: PlayerFrameProps) {
  const [origin] = useState(() =>
    playerOrigin(Application.applicationId ?? 'app.nouzot.community'),
  );
  // A new object would make the web view load the page again.
  const [source] = useState(() => ({ html: page(origin), baseUrl: origin }));
  const [shown, setShown] = useState(false);
  const view = useRef<WebView<object>>(null);
  const fullscreen = useRef(false);
  const outOfSight = useRef(false);

  useFocusEffect(
    useCallback(() => {
      const web = view.current;
      const seen = (now: boolean) => {
        outOfSight.current = !now;
        web?.injectJavaScript(now ? SHOW : HIDE);
      };
      seen(true);
      // Android's Back button leaves the full screen first, then the resource.
      const back = BackHandler.addEventListener('hardwareBackPress', () => {
        if (!fullscreen.current) return false;
        view.current?.injectJavaScript(LEAVE_FULLSCREEN);
        return true;
      });
      const state = AppState.addEventListener('change', (now) => {
        if (playsInBackground) return;
        if (now === 'background' || now === 'active') seen(now === 'active');
      });
      return () => {
        back.remove();
        state.remove();
        // Android draws the full screen over every screen of the app.
        web?.injectJavaScript(LEAVE_FULLSCREEN);
        seen(false);
      };
    }, [playsInBackground]),
  );

  // Our page has no address of its own, so a phone may call it blank or data.
  const isOurs = (url: string) =>
    /^(about:blank$|data:)/i.test(url) || url.replace(/\/$/, '') === origin;

  const heard = (word: PlayerWord) => {
    if (word === 'shown') {
      setShown(true);
      // The page may not have been there to hear it.
      if (outOfSight.current) view.current?.injectJavaScript(HIDE);
    } else if (word === 'fullscreen' || word === 'inline')
      fullscreen.current = word === 'fullscreen';
    else onFailed(word);
  };

  return (
    <View testID={testID} className="h-full w-full">
      {/* `object`: the package's own default for its extra props allows none at all. */}
      <WebView<object>
        ref={view}
        source={source}
        // Its own ground is white, which would flash in the dark.
        style={{ backgroundColor: 'transparent' }}
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={({ url, isTopFrame }) => {
          // The player itself is a frame in our page (iOS asks about those too).
          if (isTopFrame === false) return /^(https|about):/i.test(url);
          if (isOurs(url)) return true;
          if (webLink(url)) onOutsideLink(url);
          return false;
        }}
        // Android shows a page unasked when the rule's answer takes over 250 ms.
        onLoadStart={({ nativeEvent: { url } }) => {
          if (!isOurs(url)) onFailed('broken');
        }}
        onMessage={({ nativeEvent }) => heard(nativeEvent.data as PlayerWord)}
        // The phone ended the page's process, for memory: it would stay blank.
        onRenderProcessGone={() => onFailed('stopped')}
        onContentProcessDidTerminate={() => onFailed('stopped')}
        // The member's press on our play button is the one that starts it.
        mediaPlaybackRequiresUserAction={false}
        allowsInlineMediaPlayback
        allowsProtectedMedia={protectedMedia}
        allowsFullscreenVideo
        allowsLinkPreview={false}
        scrollEnabled={false}
        setSupportMultipleWindows={false}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        geolocationEnabled={false}
        thirdPartyCookiesEnabled={false}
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
