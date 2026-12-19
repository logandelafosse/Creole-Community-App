import { Redirect } from 'expo-router';

// An address that matches no screen goes to the start, where the gate decides
// what the visitor sees (ADR 0012). Expo Router's own "unmatched route" screen
// would show outside the gate, so this file replaces it.
export default function NotFound() {
  return <Redirect href="/" />;
}
