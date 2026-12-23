import { Redirect, Stack, usePathname } from 'expo-router';
import { useEffect } from 'react';

import { AskToSendFeedback } from '@/feedback/ask';
import { appGate, useGateDecision } from '@/gate/appGate';
import { GateError, GateWait } from '@/gate/GateViews';
import { PushSetup } from '@/push';

// Every screen past the gate. Nothing here renders until the account may use
// the app; anyone else goes to their gate step, and the screen they opened
// (such as a shared post) opens once they are through.
export default function AppLayout() {
  const decision = useGateDecision();
  const pathname = usePathname();
  const allowed = decision.kind === 'app' || decision.kind === 'open';

  useEffect(() => {
    if (decision.kind === 'app') appGate.clearResume();
  }, [decision.kind]);

  if (allowed) {
    return (
      <>
        <PushSetup member={decision.kind === 'app'} />
        <AskToSendFeedback member={decision.kind === 'app'} />
        <Stack screenOptions={{ headerShown: false }} />
      </>
    );
  }
  if (decision.kind === 'loading') return <GateWait />;
  if (decision.kind === 'error') {
    return <GateError code={decision.code} onRetry={() => void appGate.refresh()} />;
  }
  // Kept in memory only; a plain assignment, so repeating it on re-render is harmless.
  // The delete screen is not reopened: after a cancelled deletion the app opens at Home.
  if (pathname !== '/' && pathname !== '/delete-account') appGate.rememberResume(pathname);
  return <Redirect href={decision.step} />;
}
