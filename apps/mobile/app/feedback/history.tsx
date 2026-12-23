import { createFeedbackStore, holdFeedback, useFeedbackItems } from '@kv/feedback';
import { FeedbackHistory } from '@kv/feedback/native';
import { Redirect, router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useFeedbackSession } from '@/feedback/env';
import { deleteFeedback } from '@/feedback/files';
import { getClient } from '@/session';
import { deviceStorage } from '@/storage';

// "Your feedback" (US-FB-12): the list on this phone. Send now and Edit hold
// the item for Review and Write; nothing here sends. Delete takes the item and
// its screenshot files off the phone. Visitors have no history.
export default function FeedbackHistoryScreen() {
  const session = useFeedbackSession(getClient());
  const store = createFeedbackStore(deviceStorage());
  // Read again each time the screen comes back into view (from Write or Review) and after a delete.
  const [version, setVersion] = useState(0);
  useFocusEffect(useCallback(() => setVersion((n) => n + 1), []));
  const account = session?.account ?? null;
  const items = useFeedbackItems(store, account, version);
  if (!session) return <SafeAreaView className="flex-1 bg-background dark:bg-background-dark" />;
  if (!account) return <Redirect href="/feedback" />;
  const { owner } = session;

  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <FeedbackHistory
        key={account}
        items={items}
        onSendNow={(item) => {
          holdFeedback(account, item);
          router.push('/feedback/review');
        }}
        onEdit={(item) => {
          holdFeedback(account, item);
          router.push({ pathname: '/feedback/write', params: { kind: item.kind } });
        }}
        onDelete={(item) =>
          void deleteFeedback(store, owner, item.id).then(() => setVersion((n) => n + 1))
        }
        onNew={() => router.push('/feedback')}
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/settings'))}
      />
    </SafeAreaView>
  );
}
