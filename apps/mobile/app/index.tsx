import { Redirect } from 'expo-router';

import { appGate, useGateDecision } from '@/gate/appGate';
import { GateError, GateWait } from '@/gate/GateViews';

// The entry point: the gate's next step, or Home (or the screen that was
// opened before the gate) once the account may use the app.
export default function Index() {
  const decision = useGateDecision();
  if (decision.kind === 'loading') return <GateWait />;
  if (decision.kind === 'error') {
    return <GateError code={decision.code} onRetry={() => void appGate.refresh()} />;
  }
  if (decision.kind === 'step') return <Redirect href={decision.step} />;
  return <Redirect href={appGate.resume() ?? '/home'} />;
}
