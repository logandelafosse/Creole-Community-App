// Light or dark (Settings): what this member chose on this device, and the one
// place that applies it. Everything on screen follows from here: the `dark:`
// classes, useColorScheme() from @kv/ui/native, the system bars, the keyboard
// and system dialogs. Kept on the device, so it holds while signed out too.
import * as SecureStore from 'expo-secure-store';
import { useSyncExternalStore } from 'react';
import { Appearance, Platform } from 'react-native';

/** `system` follows the phone (on the web, the browser). */
export const APPEARANCE_CHOICES = ['system', 'light', 'dark'] as const;
export type AppearanceChoice = (typeof APPEARANCE_CHOICES)[number];

const KEY = 'kv.appearance';

let choice: AppearanceChoice = 'system';
const listeners = new Set<() => void>();

const isChoice = (value: unknown): value is AppearanceChoice =>
  (APPEARANCE_CHOICES as readonly unknown[]).includes(value);

// Read at once, not with a promise, so the choice is known before the first screen.
function load(): AppearanceChoice {
  try {
    const saved = Platform.OS === 'web' ? localStorage.getItem(KEY) : SecureStore.getItem(KEY);
    return isChoice(saved) ? saved : 'system';
  } catch {
    // Storage that can't be read leaves the app following the phone.
    return 'system';
  }
}

function save(next: AppearanceChoice): void {
  try {
    if (Platform.OS === 'web') localStorage.setItem(KEY, next);
    else SecureStore.setItem(KEY, next);
  } catch {
    // The choice still applies; it is only lost on restart (as the UI language is).
  }
}

function apply(): void {
  if (Platform.OS !== 'web') {
    Appearance.setColorScheme(choice === 'system' ? 'auto' : choice);
    return;
  }
  // The browser has no app-wide setting, so <html> carries it: the class for
  // our colours, color-scheme for scrollbars and the page behind the app.
  const scheme = choice === 'system' ? (Appearance.getColorScheme() ?? 'light') : choice;
  const html = document.documentElement;
  html.classList.toggle('dark', scheme === 'dark');
  html.style.colorScheme = scheme;
}

/** Applies the saved choice. Called once, from the root layout's file, before anything renders. */
export function startAppearance(): void {
  choice = load();
  if (Platform.OS === 'web') {
    apply();
    Appearance.addChangeListener(apply);
  } else if (choice !== 'system') {
    // Following the phone is what the app does on its own.
    apply();
  }
}

/** Changes the whole app at once and remembers the choice on this device. */
export function setAppearance(next: AppearanceChoice): void {
  // Also when it is the one shown: after a failed read, "Match my phone" shows
  // while another choice is still saved.
  choice = next;
  save(next);
  apply();
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const current = () => choice;

/** The choice as Settings shows it (not the colours: that is useColorScheme()). */
export function useAppearance(): AppearanceChoice {
  return useSyncExternalStore(subscribe, current, current);
}
