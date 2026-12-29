// Kernel: platform-neutral entry (API client, hooks, types). No react-native imports here.
export {
  configureReporting,
  isReportingEnabled,
  report,
  scrubContext,
  scrubError,
  scrubText,
} from './report';
export type {
  ReportContext,
  ReportedError,
  ReportProvider,
  ReportTags,
  SafeContext,
} from './report';
export {
  buildShareLink,
  LINK_DOMAIN,
  parseLink,
  SHARE_LINKS_ON,
  shareOnWeb,
  webLink,
} from './links';
export type { LinkKind, LinkRoute, ShareOutcome } from './links';
export { err, errorCode, ok, thrownCode } from './result';
export { RequestGate, useRequestGate } from './requests';
export { isLostAnswer, SendKey } from './sendKey';
export type { UnansweredSend } from './sendKey';
export type { DbError, Result } from './result';
export type { Page, SubjectRef } from './types';
export type { Answered, OnAnswer } from './answered';
export { createClient, storageErrorCode } from './supabase';
export type {
  ChannelStatus,
  Client,
  ClientOptions,
  FileStorage,
  RpcArgs,
  RpcName,
  RpcReturns,
  Realtime,
  StorageAdapter,
  ViewName,
  ViewQuery,
  ViewRow,
} from './supabase';
export type { Database, Json } from './database.types';
