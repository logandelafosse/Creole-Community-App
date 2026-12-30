// Asks, once after each sign-in, whether to review feedback saved on this
// phone (US-FB-12). Opening the app already signed in, or coming back to it,
// asks nothing: the feedback stays in Settings, under Your feedback. It only
// asks: Review opens the history, and an item goes out only on "Send publicly"
// in Review. There is no connectivity library, so it asks only after a request
// has worked: the member's daily quota, which also says whether a send could
// go today. Nothing is read while nothing waits.
import { createFeedbackStore, getFeedbackQuota } from '@kv/feedback';
import { signedInAccount, watchSession } from '@kv/identity';
import { useRequestGate, type Client } from '@kv/kernel';
import { term } from '@kv/localization';
import { Button, Sheet } from '@kv/ui/native';
import { router, usePathname } from 'expo-router';
import { useEffect, useRef, useState } from 'react';

import { appGate } from '@/gate/appGate';
import { getClient } from '@/session';
import { deviceStorage } from '@/storage';

/** The signed-in account, kept current as sessions change; null until read. */
function useAccount(client: Client | null): string | null {
  const gate = useRequestGate();
  const [account, setAccount] = useState<string | null>(null);
  useEffect(() => {
    if (!client) return;
    void gate.latest('account', () => signedInAccount(client), setAccount);
    return watchSession(
      client,
      (_signedIn, now) => void gate.latest('account', async () => now, setAccount),
    );
  }, [client, gate]);
  return account;
}

/** `member`: the account is past the gate. Renders the question, or nothing. */
export function AskToSendFeedback({ member }: { member: boolean }) {
  const client = getClient();
  const signedIn = useAccount(member ? client : null);
  const account = member ? signedIn : null;
  const gate = useRequestGate(account);
  const pathname = usePathname();
  // Read in the request's callback: never over the feedback screens themselves.
  const onFeedback = useRef(false);
  useEffect(() => {
    onFeedback.current = pathname === '/feedback' || pathname.startsWith('/feedback/');
  }, [pathname]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!client || !account || !appGate.takeSignIn()) return;
    // A sign-in gets one try: when this read fails, the next sign-in asks.
    void gate.latest(
      'ask',
      async () => {
        const items = await createFeedbackStore(deviceStorage()).list(account);
        if (!items.some((i) => i.state === 'waiting')) return false;
        const quota = await getFeedbackQuota(client);
        return quota.ok && !quota.value.atLimit;
      },
      (ask) => {
        if (ask && !onFeedback.current) setOpen(true);
      },
    );
  }, [client, account, gate]);

  return (
    <Sheet
      open={open && account !== null}
      onOpenChange={setOpen}
      title={term('feedback.ask.title')}
      description={term('feedback.ask.body')}
    >
      <Button
        label={term('feedback.ask.review')}
        onPress={() => {
          setOpen(false);
          router.push('/feedback/history');
        }}
      />
      <Button variant="ghost" label={term('feedback.ask.notNow')} onPress={() => setOpen(false)} />
    </Sheet>
  );
}
