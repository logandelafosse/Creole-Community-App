// Ways into feedback from the rest of the app (FB12): the "Help and feedback"
// rows on Settings, the second action under an error state, the link on the
// sign-in screen, and the link under the gate's steps for an account there.
import {
  areaForPath,
  createFeedbackStore,
  dropHeldFeedback,
  getFeedbackQuota,
  getFeedbackSettings,
  holdFeedback,
  useFeedbackItems,
  useFeedbackSettings,
  type Area,
  type WaitingItem,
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

/** Whether the sign-in link shows: not while feedback or signed-out feedback is off. */
async function readSignInOffer(client: Client): Promise<boolean> {
  const settings = await getFeedbackSettings(client);
  // A read that failed offers it, as on error states; the server refuses a visitor while off.
  return !settings.ok || (settings.value.enabled && settings.value.visitorEnabled);
}

/**
 * A visitor's item still to send on this phone (the newest saved). None with
 * a session: an account is a member (decision 16), and a visitor's item is not
 * offered to it.
 */
async function readVisitorSaved(
  client: Client,
  known?: string | null,
): Promise<WaitingItem | null> {
  const account = known !== undefined ? known : await signedInAccount(client);
  if (account) return null;
  const items = await createFeedbackStore(deviceStorage()).list(null);
  return items.find((i) => i.state === 'waiting') ?? null;
}

/**
 * "Trouble signing in? Tell the team" on the sign-in screen (US-FB-13): the
 * problem form, with "Where in the app?" set to Signing in. Hidden while
 * feedback or signed-out feedback is off, and until the first read lands. An
 * item a visitor could not send is offered again: the link opens it in the
 * form, to send, change or discard. It reads only the settings and this
 * phone's list; the visitor's device id is made by the feedback screens, once
 * they open.
 */
export function FeedbackFromSignIn() {
  const client = getClient();
  const gate = useRequestGate();
  const [offer, setOffer] = useState<boolean | null>(null);
  const [saved, setSaved] = useState<WaitingItem | null>(null);
  // Read again each time the screen comes back into view (an item sent or kept meanwhile).
  const [focus, setFocus] = useState(0);
  useFocusEffect(
    useCallback(() => {
      setFocus((n) => n + 1);
      // Out of view, the item may be sent, changed or discarded: a read still
      // out is dropped, and nothing is offered until the next read lands.
      return () => void gate.latest('saved', async () => null, setSaved);
    }, [gate]),
  );
  // The settings, from the server.
  useEffect(() => {
    if (!client || focus === 0) return;
    void gate.latest('offer', () => readSignInOffer(client), setOffer);
  }, [client, gate, focus]);
  // This phone's list, apart from the settings so it never waits on the network,
  // and again when a session starts or ends here.
  useEffect(() => {
    if (!client || focus === 0) return;
    const read = (known?: string | null) =>
      void gate.latest('saved', () => readVisitorSaved(client, known), setSaved);
    read();
    return watchSession(client, (_signedIn, id) => read(id));
  }, [client, gate, focus]);
  if (!client || !offer) return null;
  return (
    <Button
      variant="ghost"
      label={term(saved ? 'feedback.fromSignInSaved' : 'feedback.fromSignIn')}
      onPress={() =>
        // The list as it is at the press: the label may be a moment behind it.
        void gate.latest(
          'open',
          () => gate.shared('open', () => readVisitorSaved(client)),
          (now) => {
            if (now) {
              // The kept item, in the form, as Edit from "Your feedback" opens it.
              holdFeedback(null, now);
              router.push({ pathname: '/feedback/write', params: { kind: now.kind } });
              return;
            }
            // A new item, as from Choose.
            dropHeldFeedback();
            router.push({
              pathname: '/feedback/write',
              params: { kind: 'problem', area: 'sign_in' },
            });
          },
        )
      }
    />
  );
}

/**
 * The gate steps of an account with a session, and the "Where in the app?"
 * each sets: Signing in while it gets in, none after. Not the closing screen:
 * an under-age account can send nothing, feedback included.
 */
const MEMBER_STEPS = new Map<string, Area | null>([
  ['/age', 'sign_in'],
  ['/invite', 'sign_in'],
  ['/approval', 'sign_in'],
  ['/rules', 'sign_in'],
  ['/rules?again=1', null],
  ['/deletion', null],
  ['/profile', null],
  ['/suggestions', null],
]);

/**
 * The footer the gate puts under a step's screen (decision 16): an account
 * with a session has no Settings screen there, so "Need help? Tell the team"
 * is its way to the team. Null on a visitor's steps, which have their own.
 */
export function gateFooter(step: string): ReactNode {
  if (!MEMBER_STEPS.has(step)) return null;
  return <FeedbackFromGate area={MEMBER_STEPS.get(step) ?? null} />;
}

/**
 * The member flow, from a gate step. Hidden while feedback is off and until
 * the first read lands; a read that failed shows it, as on error states. Not
 * hidden by the visitors' switch: a session makes this a member.
 */
function FeedbackFromGate({ area }: { area: Area | null }) {
  const client = getClient();
  const gate = useRequestGate();
  const [offer, setOffer] = useState<boolean | null>(null);
  const [focus, setFocus] = useState(0);
  useFocusEffect(useCallback(() => setFocus((n) => n + 1), []));
  useEffect(() => {
    if (!client || focus === 0) return;
    void gate.latest(
      'offer',
      () => getFeedbackSettings(client),
      (read) => setOffer(!read.ok || read.value.enabled),
    );
  }, [client, gate, focus]);
  if (!client || !offer) return null;
  return (
    <Button
      variant="ghost"
      label={term('feedback.fromGate')}
      onPress={() => {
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
