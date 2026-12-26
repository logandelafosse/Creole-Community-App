import { router, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';

import { Composer } from '@/compose/Composer';
import { composeStore } from '@/compose/draft';
import { setPostedNotice, setUnsureNotice } from '@/compose/posted';
import { getClient } from '@/session';
import { deviceStorage } from '@/storage';

// Write a post (K53). Once sent, Home shows whether it is up or held, and why.
// Opened from a group's page (K55), that group is chosen; from a page I
// manage (K80), that page is who I post as.
export default function ComposeScreen() {
  const { group, as } = useLocalSearchParams<{ group?: string; as?: string }>();
  const store = useMemo(() => composeStore(deviceStorage()), []);
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/home'));
  return (
    <Composer
      client={getClient()}
      store={store}
      onDone={(created, open) => {
        setPostedNotice(created);
        if (open) leave();
      }}
      onUnsure={setUnsureNotice}
      onCancel={leave}
      initialGroupId={typeof group === 'string' && group !== '' ? group : null}
      initialActingAs={typeof as === 'string' && as !== '' ? as : null}
    />
  );
}
