import { router } from 'expo-router';

import { Composer } from '@/compose/Composer';
import { setPostedNotice } from '@/compose/posted';
import { getClient } from '@/session';

// Write a post (K53). Once sent, Home shows whether it is up or held, and why.
export default function ComposeScreen() {
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/home'));
  return (
    <Composer
      client={getClient()}
      onDone={(created, open) => {
        setPostedNotice(created);
        if (open) leave();
      }}
      onCancel={leave}
    />
  );
}
