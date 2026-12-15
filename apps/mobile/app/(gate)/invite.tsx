import { appGate } from '@/gate/appGate';
import { Invite } from '@/gate/Invite';
import { getClient } from '@/session';

export default function InviteScreen() {
  return <Invite client={getClient()} onDone={() => void appGate.refresh()} />;
}
