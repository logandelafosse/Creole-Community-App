import { AppState, type AppStateStatus } from 'react-native';

/**
 * Calls `listener` each time the app comes back from the background. iOS
 * reports inactive for Control Center, Face ID and system dialogs: back to
 * active from there is the same visit. Returns the unsubscribe.
 */
export function onFront(listener: () => void): () => void {
  // Started in the background, the first change to active is a new visit.
  let away = AppState.currentState === 'background';
  const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
    if (next === 'background') away = true;
    else if (next === 'active' && away) {
      away = false;
      listener();
    }
  });
  return () => sub.remove();
}
