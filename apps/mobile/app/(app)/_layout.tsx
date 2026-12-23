import { ErrorStateAction } from '@kv/ui/native';
import { Redirect, Stack, usePathname } from 'expo-router';
import { useEffect } from 'react';

import { AskToSendFeedback } from '@/feedback/ask';
import { TellTheTeam } from '@/feedback/entries';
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
        {/* Members' error states offer "Tell the team what happened" (US-FB-14).
            Set here, not at the root: the gate's screens and this layout's own
            gate error are for accounts not yet through, whose way in is the
            sign-in link (PRD decision 16). */}
        <ErrorStateAction action={decision.kind === 'app' ? <TellTheTeam /> : null}>
          <Stack screenOptions={{ headerShown: false }} />
        </ErrorStateAction>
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
