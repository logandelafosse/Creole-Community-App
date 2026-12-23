// Ways into feedback from the rest of the app (FB12): the "Help and feedback"
// rows on Settings, and the second action under an error state.
import {
  areaForPath,
  createFeedbackStore,
  dropHeldFeedback,
  getFeedbackQuota,
  getFeedbackSettings,
  useFeedbackItems,
  useFeedbackSettings,
} from '@kv/feedback';
import { FeedbackSettingsRows } from '@kv/feedback/native';
import { signedInAccount, watchSession } from '@kv/identity';
import { useRequestGate, type Client } from '@kv/kernel';
import { term } from '@kv/localization';
import { Button, ErrorStateAction } from '@kv/ui/native';
import { router, useFocusEffect, usePathname } from 'expo-router';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import { getClient } from '@/session';
import { deviceStorage } from '@/storage';

import { useFeedbackSession } from './env';

/**
 * Settings' rows (US-FB-01). What waits on this phone for the signed-in
 * account is read again each time Settings comes back into view.
 */
export function FeedbackInSettings({ client }: { client: Client | null }) {
  const account = useFeedbackSession(client)?.account ?? null;
  const settings = useFeedbackSettings(client, account);
  const [focus, setFocus] = useState(0);
  useFocusEffect(useCallback(() => setFocus((n) => n + 1), []));
  const items = useFeedbackItems(createFeedbackStore(deviceStorage()), account, focus);
  const waiting = account ? (items ?? []).filter((i) => i.state === 'waiting').length : 0;
  return (
    <FeedbackSettingsRows
      waiting={waiting}
      off={settings?.enabled === false}
      onSend={() => router.push('/feedback')}
      onHistory={() => router.push('/feedback/history')}
    />
  );
}

/** Whether "Tell the team" is offered: not when feedback is off or at today's limit. */
async function readOffer(client: Client): Promise<boolean> {
  const [settings, quota] = await Promise.all([
    getFeedbackSettings(client),
    getFeedbackQuota(client),
  ]);
  if (settings.ok && !settings.value.enabled) return false;
  // A read that failed offers it, as Choose does; the server still refuses a send past the limit.
  return !(quota.ok && quota.value.atLimit);
}

/** The signed-in account, kept current; null without a client (not a member). */
function useAccount(client: Client | null): string | null {
  const gate = useRequestGate();
  const [account, setAccount] = useState<string | null>(null);
  useEffect(() => {
    if (!client) return;
    const read = (known?: string | null) =>
      void gate.latest(
        'account',
        async () => (known !== undefined ? known : signedInAccount(client)),
        setAccount,
      );
    read();
    return watchSession(client, (_signedIn, id) => read(id));
  }, [client, gate]);
  return client ? account : null;
}

/**
 * Gives members' error states "Tell the team what happened" (US-FB-14). The
 * account, feedback.enabled and the quota are read here, once for every error
 * state on screen: each one that shows asks for a fresh read, and those asked
 * together share one. Hidden while the first read is out.
 */
export function TellTheTeamAction({ member, children }: { member: boolean; children: ReactNode }) {
  const client = getClient();
  const account = useAccount(member ? client : null);
  // Not scoped by account: the error states ask from their own effects, which
  // run before this one's scope would change. Reads are keyed by account, and
  // one for another account never shows (below).
  const gate = useRequestGate();
  const [read, setRead] = useState<{ account: string; offer: boolean } | null>(null);
  const check = useCallback(() => {
    if (!client || !account) return;
    void gate.latest(
      `offer:${account}`,
      () => gate.shared(`offer:${account}`, () => readOffer(client)),
      (offer) => setRead({ account, offer }),
    );
  }, [client, account, gate]);
  const offer = account && read?.account === account ? read.offer : null;
  // One element while nothing changes, so error states don't draw again for nothing.
  const action = useMemo(
    () => (member && account ? <TellTheTeam offer={offer} check={check} /> : null),
    [member, account, offer, check],
  );
  return <ErrorStateAction action={action}>{children}</ErrorStateAction>;
}

/**
 * The button: the problem form, with "Where in the app?" set from this
 * screen's path when it maps to a known part. Nothing else of the screen or
 * the error goes with it.
 */
function TellTheTeam({ offer, check }: { offer: boolean | null; check: () => void }) {
  useEffect(() => check(), [check]);
  const path = usePathname();
  if (offer !== true) return null;
  return (
    <Button
      variant="ghost"
      label={term('feedback.fromError')}
      onPress={() => {
        const area = areaForPath(path);
        // A new item, as from Choose.
        dropHeldFeedback();
        router.push({
          pathname: '/feedback/write',
          params: area ? { kind: 'problem', area } : { kind: 'problem' },
        });
      }}
    />
  );
}
