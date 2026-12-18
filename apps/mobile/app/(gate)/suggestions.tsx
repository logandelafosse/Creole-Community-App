import { appGate } from '@/gate/appGate';
import { Suggestions } from '@/gate/Suggestions';
import { getClient } from '@/session';

// The sign-up suggestions step (K59): follow or join, then Skip or Continue.
export default function SuggestionsScreen() {
  return <Suggestions client={getClient()} onDone={() => appGate.finishSuggestions()} />;
}
