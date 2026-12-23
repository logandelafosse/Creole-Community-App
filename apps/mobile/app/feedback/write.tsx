import {
  createFeedbackStore,
  DEFAULT_MAX_TEXT_CHARS,
  dropHeldFeedback,
  editFeedback,
  heldFeedback,
  holdFeedback,
  newFeedback,
  useFeedbackSettings,
  type FeedbackDraft,
} from '@kv/feedback';
import { FeedbackForm } from '@kv/feedback/native';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { makeId, useFeedbackSession } from '@/feedback/env';
import { getClient } from '@/session';
import { deviceStorage } from '@/storage';

// "Something isn't working" or "An idea" (US-FB-03, US-FB-05), by ?kind=.
// A checked draft is held for Review; nothing is sent from here.
export default function WriteFeedbackScreen() {
  const { kind: param } = useLocalSearchParams<{ kind?: string }>();
  const kind = param === 'idea' ? 'idea' : 'problem';
  const client = getClient();
  const session = useFeedbackSession(client);
  const settings = useFeedbackSettings(client, session?.account);
  if (!session) return <SafeAreaView className="flex-1 bg-background dark:bg-background-dark" />;

  const { account, owner } = session;
  // Edit from Review brings back the same item, with its id and key.
  const held = heldFeedback(account);
  const initial = held?.kind === kind ? held : null;
  // Read again at the press: a send from Review may have changed the held item.
  const item = (draft: FeedbackDraft) => {
    const now = heldFeedback(account);
    return now?.kind === kind ? editFeedback(now, draft, makeId) : newFeedback(draft, makeId);
  };
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/feedback'));

  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <FeedbackForm
        key={`${account ?? 'visitor'}-${kind}`}
        kind={kind}
        initial={initial}
        maxTextChars={settings?.maxTextChars ?? DEFAULT_MAX_TEXT_CHARS}
        onCheck={(draft) => {
          holdFeedback(account, item(draft));
          router.push('/feedback/review');
        }}
        onKeep={(draft) => {
          void createFeedbackStore(deviceStorage()).save(owner, item(draft), 'later');
          dropHeldFeedback();
          leave();
        }}
        onDiscard={() => {
          // A send from Review that did not go through kept the item on the
          // phone as waiting; Discard removes that copy too.
          const now = heldFeedback(account);
          if (now?.kind === kind) void createFeedbackStore(deviceStorage()).remove(owner, now.id);
          dropHeldFeedback();
          leave();
        }}
      />
    </SafeAreaView>
  );
}
