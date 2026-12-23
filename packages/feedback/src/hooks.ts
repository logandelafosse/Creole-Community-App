// The settings read the write screens make before checking a draft. No
// react-native here: the hook is React only.
import { useRequestGate, type Client } from '@kv/kernel';
import { useEffect, useState } from 'react';

import { getFeedbackSettings, type FeedbackSettings } from './server';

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
