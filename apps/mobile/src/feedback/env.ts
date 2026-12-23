// What the app adds to feedback (PRD 3.9, "Added for you"): the app's version,
// build number and variant, the platform, the UI language, and the phone's
// model and system. The member code is null here: the review screen reads it
// (api.feedback_member_code) and the server adds the same code to the issue.
import { feedbackOwner, getDeviceId, type FeedbackEnv, type FeedbackOwner } from '@kv/feedback';
import { getGate, isParticipant, signedInAccount, watchSession } from '@kv/identity';
import { useRequestGate, type Client } from '@kv/kernel';
import { inExpoGo } from '@kv/kernel/native';
import { useUiLanguage, type UiLanguage } from '@kv/localization';
import * as Application from 'expo-application';
import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { deviceStorage } from '@/storage';

import { phoneDetails } from './device';

/** Ids for feedback items, their idempotency keys and a visitor's device id. */
export const makeId = () => Crypto.randomUUID();

export function appDetails(uiLanguage: UiLanguage): FeedbackEnv['app'] {
  const config = Constants.expoConfig;
  const platform = Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'web';
  // Expo Go's own build number says nothing about this app.
  const build =
    platform === 'web'
      ? 'web'
      : inExpoGo()
        ? 'Expo Go'
        : (Application.nativeBuildVersion ?? 'unknown');
  return {
    version: config?.version ?? 'unknown',
    build,
    variant: String(config?.extra?.variant ?? 'unknown'),
    platform,
    uiLanguage,
  };
}

export function feedbackEnv(
  uiLanguage: UiLanguage,
  signedIn: boolean,
  deviceId: string | null,
): FeedbackEnv {
  return {
    app: appDetails(uiLanguage),
    device: phoneDetails(),
    signedIn,
    deviceId: signedIn ? null : deviceId,
    memberCode: null,
  };
}

export type FeedbackSession = {
  /** The signed-in account, or null for a visitor. */
  account: string | null;
  /** Who the store writes for, read before the account (FeedbackOwner). */
  owner: FeedbackOwner;
  env: FeedbackEnv;
};

type Who = { owner: FeedbackOwner; deviceId: string | null };

/** The account on this phone and what the app adds; null while it is read. */
export function useFeedbackSession(client: Client | null): FeedbackSession | null {
  const gate = useRequestGate();
  const lang = useUiLanguage();
  const [who, setWho] = useState<Who | null>(null);
  useEffect(() => {
    const read = (known?: string | null) =>
      void gate.latest(
        'who',
        async (): Promise<Who> => {
          // Read first: a sign-out while the account is read leaves its owner out of date.
          const { epoch } = feedbackOwner(null);
          const account =
            known !== undefined ? known : client ? await signedInAccount(client) : null;
          const deviceId = account ? null : await getDeviceId(deviceStorage(), makeId);
          return { owner: { account, epoch }, deviceId };
        },
        setWho,
      );
    read();
    if (!client) return;
    return watchSession(client, (_signedIn, account) => read(account));
  }, [client, gate]);
  return useMemo(
    () =>
      who && {
        account: who.owner.account,
        owner: who.owner,
        env: feedbackEnv(lang, who.owner.account !== null, who.deviceId),
      },
    [who, lang],
  );
}

/**
 * Whether this account may attach screenshots: uploads need an active account
 * with the rules accepted (PRD 3.4, US-FB-04). False for a visitor, and until read.
 * `focus` changes each time the screen comes back into view: a read that failed,
 * or said no, is made again then; one that said yes is kept.
 */
export function useMayAttach(client: Client | null, account: string | null, focus = 0): boolean {
  const gate = useRequestGate(account);
  const [read, setRead] = useState<{ account: string; may: boolean } | null>(null);
  // The account the last answer allowed: nothing to read again for it.
  const allowed = useRef<string | null>(null);
  useEffect(() => {
    if (!client || !account || allowed.current === account) return;
    void gate.latest(
      'gate',
      () => getGate(client),
      (res) => {
        const may = res.ok && isParticipant(res.value);
        allowed.current = may ? account : null;
        setRead({ account, may });
      },
    );
  }, [client, account, gate, focus]);
  return account !== null && read?.account === account && read.may;
}
