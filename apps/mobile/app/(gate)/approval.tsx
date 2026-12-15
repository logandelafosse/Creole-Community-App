import { router } from 'expo-router';

import { Approval } from '@/gate/Approval';
import { getClient } from '@/session';

export default function ApprovalScreen() {
  return <Approval client={getClient()} onMoved={() => router.replace('/')} />;
}
