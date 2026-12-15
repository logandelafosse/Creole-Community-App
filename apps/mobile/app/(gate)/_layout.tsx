import { SIGNED_OUT_STEPS } from '@kv/identity';
import { Redirect, Stack, usePathname } from 'expo-router';

import { appGate, useGateDecision } from '@/gate/appGate';
import { GateError, GateWait } from '@/gate/GateViews';

// Sign-up steps, in the order the account's state sets (nextGateStep). A
// signed-out visitor may also look at the language and closing screens; a
// signed-in account sees only its own step.
export default function GateLayout() {
  const decision = useGateDecision();
  const pathname = usePathname();

  if (decision.kind === 'loading') return <GateWait />;
  if (decision.kind === 'error') {
    return <GateError code={decision.code} onRetry={() => void appGate.refresh()} />;
  }
  if (decision.kind === 'app') return <Redirect href={appGate.resume() ?? '/home'} />;
  if (decision.kind === 'step') {
    const target = decision.step;
    const here = (path: string) => path.split('?')[0] === pathname;
    const signedOut = (SIGNED_OUT_STEPS as readonly string[]).includes(target);
    const allowed = here(target) || (signedOut && (here('/language') || here('/closed')));
    if (!allowed) return <Redirect href={target} />;
  }
  return <Stack screenOptions={{ headerShown: false }} />;
}
