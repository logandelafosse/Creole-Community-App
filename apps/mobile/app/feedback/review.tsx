import {
  createFeedbackStore,
  dropHeldFeedback,
  heldFeedback,
  holdFeedback,
  type WaitingItem,
} from '@kv/feedback';
import { ReviewFeedback } from '@kv/feedback/native';
import { Redirect, router, useNavigation, type Href } from 'expo-router';
import { useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import { makeId, useFeedbackSession, type FeedbackSession } from '@/feedback/env';
import { discardScreenshots } from '@/feedback/files';
import { leaveFeedback } from '@/feedback/leave';
import { useGateDecision } from '@/gate/appGate';
import { getClient } from '@/session';
import { endSessionHere } from '@/signOut';
import { deviceStorage } from '@/storage';

// "Check before you send" (US-FB-06, US-FB-07) for the item Write or the
// history holds. Only the press of "Send to the team" (or "Try again") sends;
// Sending and each way a send can end badly (US-FB-08 to 11) are states of this screen.
export default function ReviewFeedbackScreen() {
  const client = getClient();
  const navigation = useNavigation();
  const live = useFeedbackSession(client);
  // An account at a sign-up step can't open Settings: Done goes back to its step.
  const atStep = useGateDecision().kind === 'step';
  // The session and item a send started with, kept while it is out and after
  // it ended with the session gone: supabase-js may sign out (an expired
  // refresh token) before the function answers, and the member still sees
  // "Please sign in again", with the item saved under the account that wrote it.
  const [pinned, setPinned] = useState<{ session: FeedbackSession; item: WaitingItem } | null>(
    null,
  );
  const session = pinned?.session ?? live;
  if (!session) return <SafeAreaView className="flex-1 bg-background dark:bg-background-dark" />;
  const { account, owner, env } = session;
  const item = pinned?.item ?? heldFeedback(account);
  // Nothing held for this account (a reload, or another account): start again.
  if (!item) return <Redirect href="/feedback" />;
  const back = () =>
    router.canGoBack()
      ? router.back()
      : router.replace({ pathname: '/feedback/write', params: { kind: item.kind } });
  // The item is kept on the phone (waiting); the feedback screens go, Write's text with them.
  const leave = (href: Href, mode: 'push' | 'replace') => {
    dropHeldFeedback();
    leaveFeedback(href, navigation.getState()?.routes, mode);
  };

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
        onChange={(changed) => holdFeedback(account, changed)}
        onDone={() => leave(env.signedIn && !atStep ? '/settings' : '/', 'replace')}
        onHistory={() => leave('/feedback/history', 'push')}
        onSendStart={() => setPinned({ session, item: heldFeedback(account) ?? item })}
        onSendEnd={(state) => {
          if (state !== 'signedOut') setPinned(null);
        }}
        // The server refused the session; this phone may still hold it, and the
        // gate would send a signed-in phone back Home. End it here first,
        // keeping the saved feedback.
        onSignIn={() =>
          void (client ? endSessionHere(client) : Promise.resolve()).then(() =>
            leave('/sign-in', 'replace'),
          )
        }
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
