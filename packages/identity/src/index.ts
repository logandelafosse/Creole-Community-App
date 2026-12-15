// Identity: platform-neutral entry (API client, hooks, types). No react-native imports here.
export { ACCESS_STATES, getGate, isAccessState, isParticipant, touchActiveDay } from './gate';
export type { AccessState, Gate } from './gate';
export { hasSession, listSignInMethods, PROVIDERS, readRedirect, signIn, signOut } from './signIn';
export type {
  Provider,
  ProviderAdapter,
  ProviderResult,
  SignInMethod,
  SignInOutcome,
} from './signIn';
