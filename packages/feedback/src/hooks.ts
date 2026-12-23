// The settings read the write screens make before checking a draft. No
// react-native here: the hook is React only.
import { useRequestGate, type Client } from '@kv/kernel';
import { useEffect, useState } from 'react';

import type { FeedbackItem } from './item';
import {
  getFeedbackMemberCode,
  getFeedbackQuota,
  getFeedbackSettings,
  type FeedbackQuota,
  type FeedbackSettings,
} from './server';
import type { FeedbackStore } from './store';

/** feedback.max_text_chars until the server's value is read (0079_feedback.sql). */
export const DEFAULT_MAX_TEXT_CHARS = 2000;

/** The member-facing feedback settings, or null until read (or when the read fails). */
export function useFeedbackSettings(
  client: Client | null,
  scope: unknown,
): FeedbackSettings | null {
  const gate = useRequestGate(scope);
  const [settings, setSettings] = useState<FeedbackSettings | null>(null);
  useEffect(() => {
    if (!client) return;
    void gate.latest(
      'settings',
      () => getFeedbackSettings(client),
      (read) => setSettings(read.ok ? read.value : null),
    );
  }, [client, gate, scope]);
  return settings;
}

/**
 * The account's feedback list on this phone (null for a visitor's), or null
 * while it is read. Read again each time `version` changes, such as when the
 * screen comes back into view or an item was deleted.
 */
export function useFeedbackItems(
  store: FeedbackStore,
  account: string | null,
  version: unknown,
): FeedbackItem[] | null {
  const gate = useRequestGate(account);
  const [read, setRead] = useState<{ account: string | null; items: FeedbackItem[] } | null>(null);
  useEffect(() => {
    void gate.latest(
      'items',
      () => store.list(account),
      (items) => setRead({ account, items }),
    );
  }, [store, account, gate, version]);
  // Another account's list never shows, not even until the new read lands.
  return read && read.account === account ? read.items : null;
}

/**
 * The member's feedback quota for today, or null for a visitor, until read,
 * or when the read fails (the screen then offers both types; the server still
 * refuses a send past the limit).
 */
export function useFeedbackQuota(
  client: Client | null,
  account: string | null,
): FeedbackQuota | null {
  const gate = useRequestGate(account);
  const [read, setRead] = useState<{ account: string; quota: FeedbackQuota | null } | null>(null);
  useEffect(() => {
    if (!client || !account) return;
    void gate.latest(
      'quota',
      () => getFeedbackQuota(client),
      (res) => setRead({ account, quota: res.ok ? res.value : null }),
    );
  }, [client, account, gate]);
  return account !== null && read?.account === account ? read.quota : null;
}

/** The member code as the review screen has it (US-FB-06). */
export type MemberCodeRead =
  /** Not read yet: the row says the code is added when sent. */
  | { state: 'loading' }
  /** Read: the code, or null when the team has member codes off (no row). */
  | { state: 'read'; code: string | null }
  /** The read failed: the row says the code is added when sent. */
  | { state: 'failed' };

const LOADING: MemberCodeRead = { state: 'loading' };

/**
 * The signed-in member's own feedback code, read once per account and again
 * each time `attempt` changes (the review screen changes it on a send while
 * the last read failed). Until the new read lands the last one stays. A
 * visitor (no account) or no client reads nothing and stays `loading`. A read
 * for an account that has since signed out, or that ends after the screen
 * closed, is dropped.
 */
export function useFeedbackMemberCode(
  client: Client | null,
  account: string | null,
  attempt: unknown = 0,
): MemberCodeRead {
  const gate = useRequestGate(account);
  const [read, setRead] = useState<{ account: string; code: MemberCodeRead } | null>(null);
  useEffect(() => {
    if (!client || !account) return;
    void gate
      .latest(
        'memberCode',
        () => getFeedbackMemberCode(client),
        (res) =>
          setRead({
            account,
            code: res.ok ? { state: 'read', code: res.value } : { state: 'failed' },
          }),
      )
      .catch(() => setRead({ account, code: { state: 'failed' } }));
  }, [client, account, gate, attempt]);
  return account !== null && read?.account === account ? read.code : LOADING;
}
