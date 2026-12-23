import { SIGNED_OUT_STEPS } from '@kv/identity';
import { Redirect, Stack, usePathname } from 'expo-router';
import { useMemo } from 'react';

import { PlaceholderFooter } from '@/components/Placeholder';
import { gateFooter } from '@/feedback/entries';
import { appGate, useGateDecision } from '@/gate/appGate';
import { GateError, GateWait } from '@/gate/GateViews';

// Sign-up steps, in the order the account's state sets (nextGateStep). A
// signed-out visitor may also look at the language and closing screens; a
// signed-in account sees only its own step.
export default function GateLayout() {
  const decision = useGateDecision();
  const pathname = usePathname();
  const step = decision.kind === 'step' ? decision.step : null;
  // An account with a session has no Settings screen here: the link under its
  // step is its way to the team (decision 16).
  const footer = useMemo(() => (step ? gateFooter(step) : null), [step]);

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
  return (
    <PlaceholderFooter value={footer}>
      <Stack screenOptions={{ headerShown: false }} />
    </PlaceholderFooter>
  );
}
