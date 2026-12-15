import { appGate, useGateDecision } from '@/gate/appGate';
import { Rules } from '@/gate/Rules';
import { getClient } from '@/session';

export default function RulesScreen() {
  const decision = useGateDecision();
  const again = decision.kind === 'step' && decision.step === '/rules?again=1';
  return <Rules client={getClient()} again={again} onDone={() => void appGate.refresh()} />;
}
