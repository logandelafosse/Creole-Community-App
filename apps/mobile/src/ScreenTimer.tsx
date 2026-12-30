import { usePathname, useSegments } from 'expo-router';
import { useLayoutEffect } from 'react';

import { screenOpened } from './reporting';

/**
 * Tells reporting.ts of each screen that opens, by its pattern. A layout effect, because a
 * screen makes its first requests in its own effects, which run after it.
 */
export function ScreenTimer() {
  const segments = useSegments().join('/');
  // From one post to another the pattern is the same. The address itself goes nowhere.
  const pathname = usePathname();
  useLayoutEffect(() => screenOpened(segments), [segments, pathname]);
  return null;
}
