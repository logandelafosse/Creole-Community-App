import { editFeedback, heldFeedback, holdFeedback, type Screenshot } from '@kv/feedback';
import { CheckScreenshot } from '@kv/feedback/native';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { makeId, useFeedbackSession } from '@/feedback/env';
import { getClient } from '@/session';

// "Check your screenshot" (US-FB-04), for screenshot ?n= of the item Write
// holds. A saved cover or crop is held at once, so leaving by Back or a gesture
// never keeps the uncovered file; Remove holds the item as changed; both Done
// and Remove go back to Write.
export default function CheckScreenshotScreen() {
  const { n } = useLocalSearchParams<{ n?: string }>();
  const session = useFeedbackSession(getClient());
  if (!session) return <SafeAreaView className="flex-1 bg-background dark:bg-background-dark" />;
  const { account } = session;
  const held = heldFeedback(account);
  const index = Number(n);
  const shot = held?.screenshots[index];
  // Nothing held for this account (a reload, or another account): start again.
  if (!held || !shot?.uri) return <Redirect href="/feedback" />;
  const back = () =>
    router.canGoBack()
      ? router.back()
      : router.replace({ pathname: '/feedback/write', params: { kind: held.kind } });
  // Read again at the change: a cover saved earlier on this screen held a new item.
  const hold = (change: (now: Screenshot[]) => Screenshot[]) => {
    const now = heldFeedback(account) ?? held;
    holdFeedback(account, editFeedback(now, { screenshots: change(now.screenshots) }, makeId));
  };

  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <CheckScreenshot
        key={`${account ?? 'visitor'}-${index}`}
        uri={shot.uri}
        onEdited={(uri) =>
          // A covered or cropped screenshot is a new file, not yet uploaded: an
          // id the one before had is dropped, so the new file goes up at send.
          hold((now) => now.map((s, i) => (i === index ? { uri } : s)))
        }
        onDone={back}
        onRemove={() => {
          hold((now) => now.filter((_, i) => i !== index));
          back();
        }}
      />
    </SafeAreaView>
  );
}
