import { FeedbackSent } from '@kv/feedback/native';
import { Redirect, useLocalSearchParams, useNavigation } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useFeedbackSession } from '@/feedback/env';
import { leaveFeedback } from '@/feedback/leave';
import { getClient } from '@/session';

// "Thanks. The team has it." (US-FB-07). "See your feedback" comes with the
// history (FB11).
export default function SentFeedbackScreen() {
  const { reference } = useLocalSearchParams<{ reference?: string }>();
  const navigation = useNavigation();
  const session = useFeedbackSession(getClient());
  if (!reference) return <Redirect href="/feedback" />;
  if (!session) return <SafeAreaView className="flex-1 bg-background dark:bg-background-dark" />;
  const signedIn = session.env.signedIn;
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <FeedbackSent
        reference={reference}
        signedIn={signedIn}
        onDone={() =>
          leaveFeedback(signedIn ? '/settings' : '/', navigation.getState()?.routes, 'replace')
        }
      />
    </SafeAreaView>
  );
}
