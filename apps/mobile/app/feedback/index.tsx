import { dropHeldFeedback, useFeedbackQuota } from '@kv/feedback';
import { ChooseFeedback } from '@kv/feedback/native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useFeedbackSession } from '@/feedback/env';
import { getClient } from '@/session';

// "Help and feedback" (US-FB-02). Outside (app) and (gate), so members,
// visitors and accounts at the gate share one set of feedback screens (PRD 3.2).
export default function ChooseFeedbackScreen() {
  const client = getClient();
  const session = useFeedbackSession(client);
  // Members only: at the daily limit both types are off until tomorrow (US-FB-10).
  const quota = useFeedbackQuota(client, session?.account ?? null);
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <ChooseFeedback
        limit={quota?.atLimit ? quota.used : null}
        onChoose={(kind) => {
          // A new choice starts a new item.
          dropHeldFeedback();
          router.push({ pathname: '/feedback/write', params: { kind } });
        }}
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
      />
    </SafeAreaView>
  );
}
