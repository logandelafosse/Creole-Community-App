import { Rules } from '@/gate/Rules';
import { getClient } from '@/session';

/** The current community rules, to read again from Settings (K94). */
export default function CommunityRulesScreen() {
  return <Rules client={getClient()} />;
}
