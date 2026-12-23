import {
  createFeedbackStore,
  DEFAULT_MAX_TEXT_CHARS,
  dropHeldFeedback,
  editFeedback,
  heldFeedback,
  holdFeedback,
  isArea,
  newFeedback,
  useFeedbackSettings,
  type FeedbackDraft,
  type Screenshot,
} from '@kv/feedback';
import { FeedbackForm } from '@kv/feedback/native';
import { pickPhoto } from '@kv/media/native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import { makeId, useFeedbackSession, useMayAttach } from '@/feedback/env';
import { deleteFeedback, discardScreenshots } from '@/feedback/files';
import { getClient } from '@/session';
import { deviceStorage } from '@/storage';

// "Something isn't working" or "An idea" (US-FB-03, US-FB-05), by ?kind=;
// ?area= sets "Where in the app?" on a new item (from an error screen, US-FB-14).
// A checked draft is held for Review; nothing is sent from here.
export default function WriteFeedbackScreen() {
  const { kind: param, area } = useLocalSearchParams<{ kind?: string; area?: string }>();
  const kind = param === 'idea' ? 'idea' : 'problem';
  const client = getClient();
  const session = useFeedbackSession(client);
  const settings = useFeedbackSettings(client, session?.account);
  const account = session?.account ?? null;
  // The screenshots on the form; back from "Check your screenshot" (or Review),
  // which hold the item as changed, they are read again from the held item.
  const [shots, setShots] = useState<Screenshot[]>([]);
  // Counts the times this screen came into view: a gate read that failed is made again.
  const [focus, setFocus] = useState(0);
  useFocusEffect(
    useCallback(() => {
      const now = heldFeedback(account);
      setShots(now?.kind === kind ? now.screenshots : []);
      setFocus((n) => n + 1);
    }, [account, kind]),
  );
  const mayAttach = useMayAttach(client, account, focus);
  if (!session) return <SafeAreaView className="flex-1 bg-background dark:bg-background-dark" />;

  const { owner } = session;
  // Edit from Review brings back the same item, with its id and key.
  const held = heldFeedback(account);
  const initial = held?.kind === kind ? held : null;
  // Read again at the press: a send from Review may have changed the held item.
  const item = (draft: FeedbackDraft) => {
    const now = heldFeedback(account);
    return now?.kind === kind ? editFeedback(now, draft, makeId) : newFeedback(draft, makeId);
  };
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/feedback'));
  const attach = mayAttach && settings?.screenshotsEnabled && settings.maxScreenshots > 0;

  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <FeedbackForm
        key={`${account ?? 'visitor'}-${kind}`}
        kind={kind}
        initial={initial}
        area={isArea(area) ? area : null}
        maxTextChars={settings?.maxTextChars ?? DEFAULT_MAX_TEXT_CHARS}
        visitor={account === null}
        screenshots={
          // An active member only, while the team takes screenshots (US-FB-04).
          // Screenshots already on the item stay in view, with no Add, so they
          // can be checked or removed rather than sent unseen.
          attach || shots.length > 0
            ? {
                list: shots,
                max: attach ? settings.maxScreenshots : 0,
                pick: () => pickPhoto('feedback'),
                onChange: setShots,
                onOpen: (index, draft) => {
                  holdFeedback(account, item(draft));
                  router.push({ pathname: '/feedback/screenshot', params: { n: String(index) } });
                },
              }
            : null
        }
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
          // phone as waiting; Discard removes that copy too. The screenshot
          // files go with it: the form's, the held item's and the stored copy's.
          const now = heldFeedback(account);
          if (now?.kind === kind) {
            const all = [...now.screenshots, ...shots];
            void deleteFeedback(createFeedbackStore(deviceStorage()), owner, now.id, all);
          } else discardScreenshots(shots);
          dropHeldFeedback();
          leave();
        }}
      />
    </SafeAreaView>
  );
}
