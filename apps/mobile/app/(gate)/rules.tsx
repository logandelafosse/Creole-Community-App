import { router, useLocalSearchParams } from 'expo-router';

import { Rules } from '@/gate/Rules';
import { getClient } from '@/session';

export default function RulesScreen() {
  const { again } = useLocalSearchParams<{ again?: string }>();
  return <Rules client={getClient()} again={again === '1'} onDone={() => router.replace('/')} />;
}
