import { FeedbackSent } from '@kv/feedback/native';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useFeedbackSession } from '@/feedback/env';
import { getClient } from '@/session';

// "Thanks. The team has it." (US-FB-07). "See your feedback" comes with the
// history (FB11).
export default function SentFeedbackScreen() {
  const { reference } = useLocalSearchParams<{ reference?: string }>();
  const session = useFeedbackSession(getClient());
  if (!reference) return <Redirect href="/feedback" />;
  if (!session) return <SafeAreaView className="flex-1 bg-background dark:bg-background-dark" />;
  const signedIn = session.env.signedIn;
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <FeedbackSent
        reference={reference}
        signedIn={signedIn}
        onDone={() => router.replace(signedIn ? '/settings' : '/')}
      />
    </SafeAreaView>
  );
}
