import { FeedbackSent } from '@kv/feedback/native';
import { Redirect, router, useLocalSearchParams, useNavigation } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useFeedbackSession } from '@/feedback/env';
import { leaveFeedback } from '@/feedback/leave';
import { useGateDecision } from '@/gate/appGate';
import { getClient } from '@/session';

// "Thanks. The team has it." (US-FB-07). Sent sits on Settings alone, so
// "See your feedback" takes its place and Back from the history goes there.
export default function SentFeedbackScreen() {
  const { reference } = useLocalSearchParams<{ reference?: string }>();
  const navigation = useNavigation();
  const session = useFeedbackSession(getClient());
  // An account at a sign-up step can't open Settings: Done goes back to its step.
  const atStep = useGateDecision().kind === 'step';
  if (!reference) return <Redirect href="/feedback" />;
  if (!session) return <SafeAreaView className="flex-1 bg-background dark:bg-background-dark" />;
  const signedIn = session.env.signedIn;
  const toSettings = signedIn && !atStep;
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <FeedbackSent
        reference={reference}
        signedIn={signedIn}
        atStep={signedIn && atStep}
        onDone={() =>
          leaveFeedback(toSettings ? '/settings' : '/', navigation.getState()?.routes, 'replace')
        }
        onHistory={signedIn ? () => router.replace('/feedback/history') : undefined}
      />
    </SafeAreaView>
  );
}
