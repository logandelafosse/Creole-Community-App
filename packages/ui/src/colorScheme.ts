import { useColorScheme as useNativeWindScheme } from 'nativewind';
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

export type ColorScheme = 'light' | 'dark';

// On the web the `dark` class on <html> decides which colours the `dark:`
// classes give, so the hook reads that class rather than the browser's setting.
type Root = { classList: { contains: (name: string) => boolean } };
const root = () => (globalThis as { document?: { documentElement: Root } }).document;

function subscribe(onChange: () => void): () => void {
  const html = root()?.documentElement;
  if (!html) return () => undefined;
  const observer = new MutationObserver(onChange);
  observer.observe(html as unknown as Node, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}

const webScheme = (): ColorScheme =>
  root()?.documentElement.classList.contains('dark') ? 'dark' : 'light';

const useWebScheme = (): ColorScheme => useSyncExternalStore(subscribe, webScheme, webScheme);

const usePhoneScheme = (): ColorScheme => useNativeWindScheme().colorScheme ?? 'light';

/**
 * Light or dark, for `color(name, scheme)` where a class can't go. It reads
 * what the `dark:` classes read, so a screen never shows half of each. Use it
 * instead of React Native's own hook, which knows only the browser's setting
 * on the web (lint fails on that one).
 */
export const useColorScheme: () => ColorScheme =
  Platform.OS === 'web' ? useWebScheme : usePhoneScheme;
