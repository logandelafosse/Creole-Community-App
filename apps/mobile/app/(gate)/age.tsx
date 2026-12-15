import { router } from 'expo-router';

import { Age } from '@/gate/Age';
import { appGate } from '@/gate/appGate';
import { getAgeSignalReader, getClient } from '@/session';

export default function AgeScreen() {
  return (
    <Age
      client={getClient()}
      readSignal={getAgeSignalReader()}
      onDone={() => void appGate.refresh()}
      onIneligible={() => router.replace('/closed')}
    />
  );
}
