import { appGate } from '@/gate/appGate';
import { Approval } from '@/gate/Approval';
import { getClient } from '@/session';

export default function ApprovalScreen() {
  return <Approval client={getClient()} onMoved={() => void appGate.refresh()} />;
}
