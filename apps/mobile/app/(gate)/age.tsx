import { router } from 'expo-router';

import { Age } from '@/gate/Age';
import { getAgeSignalReader, getClient } from '@/session';

export default function AgeScreen() {
  return (
    <Age
      client={getClient()}
      readSignal={getAgeSignalReader()}
      onDone={() => router.replace('/')}
      onIneligible={() => router.replace('/closed')}
    />
  );
}
