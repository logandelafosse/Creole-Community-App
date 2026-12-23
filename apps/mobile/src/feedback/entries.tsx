// Ways into feedback from the rest of the app (FB12): the "Help and feedback"
// rows on Settings, and the second action under an error state.
import {
  areaForPath,
  createFeedbackStore,
  dropHeldFeedback,
  useFeedbackItems,
  useFeedbackQuota,
  useFeedbackSettings,
} from '@kv/feedback';
import { FeedbackSettingsRows } from '@kv/feedback/native';
import type { Client } from '@kv/kernel';
import { term } from '@kv/localization';
import { Button } from '@kv/ui/native';
import { router, useFocusEffect, usePathname } from 'expo-router';
import { useCallback, useState } from 'react';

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

/**
 * "Tell the team what happened" under an error state (US-FB-14): the problem
 * form, with "Where in the app?" set from this screen's path when it maps to a
 * known part. Nothing else of the screen or the error goes with it. Hidden
 * while the account is read, when feedback is off and at the daily limit; a
 * quota that can't be read offers it, as Choose does.
 */
export function TellTheTeam() {
  const client = getClient();
  const account = useFeedbackSession(client)?.account ?? null;
  const settings = useFeedbackSettings(client, account);
  const quota = useFeedbackQuota(client, account);
  const path = usePathname();
  if (!account || settings?.enabled === false || quota?.atLimit) return null;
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
