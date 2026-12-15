import { router } from 'expo-router';

import { Invite } from '@/gate/Invite';
import { getClient } from '@/session';

export default function InviteScreen() {
  return <Invite client={getClient()} onDone={() => router.replace('/')} />;
}
