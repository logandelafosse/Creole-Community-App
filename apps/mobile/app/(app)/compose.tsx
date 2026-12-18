import { router } from 'expo-router';
import { useMemo } from 'react';

import { Composer } from '@/compose/Composer';
import { composeStore } from '@/compose/draft';
import { setPostedNotice } from '@/compose/posted';
import { getClient } from '@/session';
import { deviceStorage } from '@/storage';

// Write a post (K53). Once sent, Home shows whether it is up or held, and why.
export default function ComposeScreen() {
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
      onCancel={leave}
    />
  );
}
