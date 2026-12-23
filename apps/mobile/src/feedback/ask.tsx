// Asks, once each time the app comes to the foreground, whether to review
// feedback saved on this phone (US-FB-12). It only asks: Review opens the
// history, and an item goes out only on "Send to the team" in Review. There is
// no connectivity library, so it asks only after a request made on this
// foreground has worked: the member's daily quota, which also says whether a
// send could go today. Nothing is read while nothing waits.
import { createFeedbackStore, getFeedbackQuota } from '@kv/feedback';
import { signedInAccount, watchSession } from '@kv/identity';
import { useRequestGate, type Client } from '@kv/kernel';
import { term } from '@kv/localization';
import { Button, Sheet } from '@kv/ui/native';
import { router, usePathname } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import { getClient } from '@/session';
import { deviceStorage } from '@/storage';

/**
 * Counts the times the app came back from the background; mounting counts as
 * the first. iOS reports inactive for Control Center, Face ID and system
 * dialogs: back to active from there is the same foreground.
 */
function useForegrounds(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    // Mounted in the background, the first change to active is a new foreground.
    let away = AppState.currentState === 'background';
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'background') away = true;
      else if (next === 'active' && away) {
        away = false;
        setCount((n) => n + 1);
      }
    });
    return () => sub.remove();
  }, []);
  return count;
}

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
  const foreground = useForegrounds();
  const gate = useRequestGate(account);
  const pathname = usePathname();
  // Read in the request's callback: never over the feedback screens themselves.
  const onFeedback = useRef(false);
  useEffect(() => {
    onFeedback.current = pathname === '/feedback' || pathname.startsWith('/feedback/');
  }, [pathname]);
  // The foreground (with its account) already asked about.
  const asked = useRef<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!client || !account) return;
    const round = `${account}:${foreground}`;
    if (asked.current === round) return;
    // A foreground that comes while a read is out shares it (one read), and
    // only the newest foreground's call applies the answer.
    void gate.latest(
      'ask',
      () =>
        gate.shared('read', async () => {
          const items = await createFeedbackStore(deviceStorage()).list(account);
          if (!items.some((i) => i.state === 'waiting')) return false;
          const quota = await getFeedbackQuota(client);
          return quota.ok && !quota.value.atLimit;
        }),
      (ask) => {
        if (!ask || onFeedback.current || asked.current === round) return;
        asked.current = round;
        setOpen(true);
      },
    );
  }, [client, account, foreground, gate]);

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
