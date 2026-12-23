// Feedback: platform-neutral entry (types, validation, the store on this phone,
// the device id, the server reads and the one send). No react-native imports here.
export {
  areaForPath,
  AREAS,
  charsLeft,
  editFeedback,
  isArea,
  isReplyEmail,
  newFeedback,
  validateFeedback,
} from './item';
export type {
  Area,
  FeedbackDraft,
  FeedbackEnv,
  FeedbackItem,
  FeedbackProblem,
  Kind,
  Platform,
  SavedWhy,
  Screenshot,
  SentItem,
  UiLanguage,
  WaitingItem,
} from './item';
export {
  createFeedbackStore,
  feedbackItemsKey,
  feedbackOwner,
  forgetFeedback,
  MAX_SENT,
  retireFeedbackOwners,
} from './store';
export type { FeedbackOwner, FeedbackStore } from './store';
export { DEVICE_ID_KEY, getDeviceId } from './device';
export { getFeedbackMemberCode, getFeedbackQuota, getFeedbackSettings } from './server';
export {
  DEFAULT_MAX_TEXT_CHARS,
  useFeedbackItems,
  useFeedbackMemberCode,
  useFeedbackQuota,
  useFeedbackSettings,
} from './hooks';
export type { MemberCodeRead } from './hooks';
export type { FeedbackQuota, FeedbackSettings } from './server';
export {
  afterSend,
  feedbackRequest,
  SEND_FUNCTION,
  SEND_TIMEOUT_MS,
  sendFeedback,
  stateForCode,
} from './send';
export type { SendOutcome, SendState, SendTimer } from './send';
export { submitFeedback, submitWithScreenshots } from './submit';
export type { Submitted } from './submit';
export { dragBox, fitInto, forgetUploads, inPixels, uploadScreenshots } from './screenshots';
export type { Box, ScreenshotUpload, Uploaded } from './screenshots';
export { dropHeldFeedback, heldFeedback, holdFeedback } from './hold';
export { buildReview } from './review';
export type { ReviewRow } from './review';
