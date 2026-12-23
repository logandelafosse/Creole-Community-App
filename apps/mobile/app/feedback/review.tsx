import { createFeedbackStore, dropHeldFeedback, heldFeedback, holdFeedback } from '@kv/feedback';
import { ReviewFeedback } from '@kv/feedback/native';
import { Redirect, router, useNavigation } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { makeId, useFeedbackSession } from '@/feedback/env';
import { discardScreenshots } from '@/feedback/files';
import { leaveFeedback } from '@/feedback/leave';
import { getClient } from '@/session';
import { deviceStorage } from '@/storage';

// "Check before you send" (US-FB-06, US-FB-07) for the item Write holds.
// Only the press of "Send to the team" sends; Sending is a state of this screen.
export default function ReviewFeedbackScreen() {
  const client = getClient();
  const navigation = useNavigation();
  const session = useFeedbackSession(client);
  if (!session) return <SafeAreaView className="flex-1 bg-background dark:bg-background-dark" />;
  const { account, owner, env } = session;
  const item = heldFeedback(account);
  // Nothing held for this account (a reload, or another account): start again.
  if (!item) return <Redirect href="/feedback" />;
  const back = () =>
    router.canGoBack()
      ? router.back()
      : router.replace({ pathname: '/feedback/write', params: { kind: item.kind } });

  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <ReviewFeedback
        key={account ?? 'visitor'}
        client={client}
        store={createFeedbackStore(deviceStorage())}
        owner={owner}
        env={env}
        item={item}
        makeId={makeId}
        onEdit={back}
        onBack={back}
        onKept={(kept) => holdFeedback(account, kept)}
        onSent={(reference) => {
          // The team has it: the phone keeps only the reference, not the files.
          discardScreenshots(heldFeedback(account)?.screenshots ?? item.screenshots);
          dropHeldFeedback();
          // Choose and Write go too: Write still holds the sent text.
          leaveFeedback(
            { pathname: '/feedback/sent', params: { reference } },
            navigation.getState()?.routes,
            'push',
          );
        }}
      />
    </SafeAreaView>
  );
}
