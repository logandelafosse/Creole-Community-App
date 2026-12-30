// The settings read the write screens make before checking a draft. No
// react-native here: the hook is React only.
import { useRequestGate, type Client } from '@kv/kernel';
import { useEffect, useState } from 'react';

import type { FeedbackItem } from './item';
import {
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
