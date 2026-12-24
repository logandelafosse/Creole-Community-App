import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Platform, View } from 'react-native';

import { announce, decorative } from '../a11y';
import { Text } from './Text';

const SLIDE_MS = 250;
/** How far the pill rises as it slides in, in points. */
const RISE = 80;

export type ToastProps = {
  /** What it says, or null when nothing shows. Keep one object while it shows: a new one starts over. */
  message: Shown | null;
  /** Called once the toast has left; set message to null then. */
  onDone: () => void;
  /** Points between the pill and the bottom of the screen: the tab bar's height and a little more. */
  bottom: number;
  /** How long it stays before it slides away. */
  showMs?: number;
};

/**
 * A short message that slides up from the bottom, stays a moment and leaves on
 * its own: an ink pill with a small gold dot (docs/design/README.md). Taps go
 * through it to the screen below, so it never holds anything back; don't put
 * an action or the only copy of important text in it. Keep it mounted, so
 * screen readers hear the message when it changes.
 */
export function Toast({ message, onDone, bottom, showMs = 8000 }: ToastProps) {
  // 0 is below its place and clear, 1 is in place.
  const [slide] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!message) return;
    announce(shownLabel(message));
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const move = (toValue: number, duration: number, then?: () => void) =>
      Animated.timing(slide, {
        toValue,
        duration,
        useNativeDriver: Platform.OS !== 'web',
      }).start(({ finished }) => {
        if (finished && live) then?.();
      });
    void AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => false)
      .then((still) => {
        if (!live) return;
        const duration = still ? 0 : SLIDE_MS;
        move(1, duration);
        timer = setTimeout(() => move(0, duration, onDone), showMs);
      });
    return () => {
      live = false;
      clearTimeout(timer);
      slide.stopAnimation();
      slide.setValue(0);
    };
  }, [message, onDone, showMs, slide]);

  return (
    <View
      className="absolute inset-x-4 items-center"
      pointerEvents="none"
      style={{ bottom }}
      accessibilityLiveRegion="polite"
    >
      {message ? (
        <Animated.View
          testID="toast"
          style={{
            opacity: slide,
            transform: [
              { translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [RISE, 0] }) },
            ],
          }}
        >
          <View className="max-w-md flex-row items-center gap-2.5 rounded-card bg-foreground px-5 py-3 dark:bg-foreground-dark">
            <View {...decorative} className="h-2 w-2 rounded-full bg-accent dark:bg-accent-dark" />
            <Text
              tone="inherit"
              className="shrink text-background dark:text-background-dark"
              accessibilityLabel={shownLabel(message)}
            >
              <ShownText value={message} />
            </Text>
          </View>
        </Animated.View>
      ) : null}
    </View>
  );
}
