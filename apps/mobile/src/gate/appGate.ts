// The app's one gate controller, and the hook layouts read it with.
import { useSyncExternalStore } from 'react';

import { forgetCompose } from '@/compose/draft';
import { setPostedNotice } from '@/compose/posted';
import { getClient } from '@/session';
import { deviceLanguageStore, deviceStorage } from '@/storage';

import { createGateController, type Decision } from './controller';
import { sentCodeStore } from './sentCode';

export const appGate = createGateController({
  client: getClient(),
  languageStore: deviceLanguageStore(),
  forgetAccount: () => {
    setPostedNotice(null);
    void forgetCompose(deviceStorage());
  },
  forgetSentCode: () => void sentCodeStore(deviceStorage()).forget(),
});

export function useGateDecision(): Decision {
  return useSyncExternalStore(appGate.subscribe, appGate.decision, appGate.decision);
}
