// Identity: platform-neutral entry (API client, hooks, types). No react-native imports here.
export { noStoreSignal, parseBirthYear, signalFromRange, submitAgeCheck } from './age';
export type { AgeSignalReader, BirthMonth, StoreAgeSignal } from './age';
export {
  EMAIL_CODE_RESEND_SECONDS,
  EMAIL_CODE_TTL_SECONDS,
  normalizeCode,
  normalizeEmail,
  requestEmailCode,
  resendWaitSeconds,
  verifyEmailCode,
} from './emailCode';
export {
  cancelInviteCode,
  COMMUNITY_ROLES,
  getInviteDefaultDays,
  getMyRoles,
  getSignupMode,
  INVITE_LIMITS,
  INVITE_PAGE_SIZE,
  INVITE_USES_LIMIT,
  isSignupMode,
  listInviteCodes,
  listInviteUses,
  listPendingAccounts,
  listStaff,
  parseInviteForm,
  setRole,
} from './admin';
export type {
  CommunityRole,
  InviteCode,
  InviteField,
  InviteForm,
  InviteRequest,
  InviteUse,
  PendingAccount,
  StaffMember,
} from './admin';
export {
  approveAccount,
  createInviteCodes,
  redeemInvite,
  setSignupMode,
  SIGNUP_MODES,
} from './invite';
export type { SignupMode } from './invite';
export {
  ACCESS_STATES,
  communityDay,
  getGate,
  isAccessState,
  isParticipant,
  nextGateStep,
  saveUiLanguage,
  SIGNED_OUT_STEPS,
  touchActiveDay,
  watchSession,
} from './gate';
export type { AccessState, Gate, GateInput, GateStep } from './gate';
export { cancelDeletion, DELETION_GRACE_DAYS, requestDeletion } from './deletion';
export { acceptRules, getRules, publishRules } from './rules';
export type { Rules } from './rules';
export {
  hasSession,
  listSignInMethods,
  PROVIDERS,
  readRedirect,
  retrySession,
  signedInAccount,
  signIn,
  signOut,
  storedAccount,
} from './signIn';
export type {
  Provider,
  ProviderAdapter,
  ProviderResult,
  SignInMethod,
  SignInOutcome,
} from './signIn';
