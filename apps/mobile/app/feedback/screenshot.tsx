import { editFeedback, heldFeedback, holdFeedback, type Screenshot } from '@kv/feedback';
import { CheckScreenshot } from '@kv/feedback/native';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { makeId, useFeedbackSession } from '@/feedback/env';
import { getClient } from '@/session';

// "Check your screenshot" (US-FB-04), for screenshot ?n= of the item Write
// holds. Done or Remove holds the item as changed and goes back to Write.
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
  const keep = (screenshots: Screenshot[]) => {
    holdFeedback(account, editFeedback(held, { screenshots }, makeId));
    back();
  };

  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <CheckScreenshot
        key={`${account ?? 'visitor'}-${index}`}
        uri={shot.uri}
        onDone={(uri) =>
          // A covered or cropped screenshot is a new file, not yet uploaded.
          uri === shot.uri
            ? back()
            : keep(held.screenshots.map((s, i) => (i === index ? { uri } : s)))
        }
        onRemove={() => keep(held.screenshots.filter((_, i) => i !== index))}
      />
    </SafeAreaView>
  );
}
