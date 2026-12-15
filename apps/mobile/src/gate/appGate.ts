// The app's one gate controller, and the hook layouts read it with.
import { useSyncExternalStore } from 'react';

import { getClient } from '@/session';
import { deviceLanguageStore } from '@/storage';

import { createGateController, type Decision } from './controller';

export const appGate = createGateController({
  client: getClient(),
  languageStore: deviceLanguageStore(),
});

export function useGateDecision(): Decision {
  return useSyncExternalStore(appGate.subscribe, appGate.decision, appGate.decision);
}
