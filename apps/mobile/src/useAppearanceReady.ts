import { useColorScheme } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

import { useAppearance } from './appearance';

/** Longest wait for the phone to confirm the mode; the app must never stay blank over a colour. */
const MAX_WAIT_MS = 1000;

/**
 * False while the app opens and its colours are not yet in the chosen mode.
 * On a phone the choice reaches the `dark:` classes in a round trip through the
 * system, and a screen drawn before that would show the phone's mode, then
 * switch. Once true it stays true: a later change in Settings blanks nothing.
 */
export function useAppearanceReady(): boolean {
  const choice = useAppearance();
  const scheme = useColorScheme();
  const [ready, setReady] = useState(false);
  const settled = Platform.OS === 'web' || choice === 'system' || scheme === choice;
  if (settled && !ready) setReady(true);

  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => setReady(true), MAX_WAIT_MS);
    return () => clearTimeout(timer);
  }, [ready]);

  return ready || settled;
}
